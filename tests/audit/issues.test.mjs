import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Issue lifecycle, handover, the 15-day report and storing the agent's pulls (src/lib/audit). Made-up data only.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const I = await jiti.import(path.join(root, "src/lib/audit/issues.ts"));
const RP = await jiti.import(path.join(root, "src/lib/audit/report.ts"));
const SY = await jiti.import(path.join(root, "src/lib/audit/sync.ts"));
const S = await jiti.import(path.join(root, "src/lib/audit/settings.ts"));

const staff = { id: "u1", name: "Ravi", role: "staff" };
const reviewer = { id: "u2", name: "Neha", role: "reviewer" };
const viewer = { id: "u0", name: "Old staff", role: "viewer" };
const day = (d) => new Date(`${d}T06:00:00Z`);
const f = (key, area = "purchase", period = "2026-11") => ({ key, area, check: "x", severity: "high", title: key, period });
const run = { areas: ["purchase", "bank"], from: "2026-11-01", to: "2026-11-30" };

test("checks open, keep and close issues; done is confirmed by the next pull", () => {
  let r = I.syncFindings([], [f("a"), f("b"), f("c", "bank")], run, { id: "u1", name: "Ravi" }, day("2026-12-01"));
  assert.equal(r.opened, 3);
  assert.ok(r.issues.every((i) => i.status === "open" && i.owner === "u1"));
  let issues = r.issues;
  const a = issues.find((i) => i.key === "a");
  issues = issues.map((i) => (i.key === "a" ? I.act(i, { kind: "done" }, staff, day("2026-12-02")) : i));
  assert.equal(issues.find((i) => i.key === "a").status, "done");
  // next pull: "a" still found -> reopened; "b" gone -> closed; "c" in an area that did not run -> untouched
  r = I.syncFindings(issues, [f("a")], { ...run, areas: ["purchase"] }, null, day("2026-12-03"));
  assert.equal(r.reopened, 1);
  assert.equal(r.closed, 1);
  assert.equal(r.issues.find((i) => i.key === "a").status, "open");
  assert.match(r.issues.find((i) => i.key === "a").events.at(-1).note, /still find/);
  assert.equal(r.issues.find((i) => i.key === "b").status, "closed");
  assert.equal(r.issues.find((i) => i.key === "c").status, "open");
  // an issue of another period is not closed by a run of this period
  const old = I.syncFindings([], [f("z", "purchase", "2026-10")], run, null).issues;
  assert.equal(I.syncFindings(old, [], run, null).issues[0].status, "open");
  assert.equal(a.id.startsWith("i_"), true);
});

test("not done needs a reason; reviewer judges it; staff cannot; viewer can do nothing", () => {
  const [i0] = I.syncFindings([], [f("a")], run, null, day("2026-11-20")).issues;
  assert.throws(() => I.act(i0, { kind: "not_done", reason: " " }, staff), /reason/);
  const i1 = I.act(i0, { kind: "not_done", reason: "Party has not sent the bill" }, staff, day("2026-11-21"));
  assert.equal(i1.status, "not_done");
  assert.equal(I.awaitingVerdict([i1]).length, 1);
  assert.throws(() => I.act(i1, { kind: "verdict", ok: false }, staff), /reviewer/);
  assert.throws(() => I.act(i1, { kind: "note", text: "x" }, viewer), /staff now on this client/);
  const i2 = I.act(i1, { kind: "verdict", ok: false, note: "Ask again with a date" }, reviewer, day("2026-11-22"));
  assert.equal(I.stuckWhy(i2, 14, day("2026-11-23")), "Reason not accepted");
  const i3 = I.act(i1, { kind: "verdict", ok: true }, reviewer, day("2026-11-22"));
  assert.equal(I.stuckWhy(i3, 14, day("2026-11-25")), null);
  assert.match(I.stuckWhy(i3, 14, day("2026-12-06")), /Not done for 15 days/);
  // push to staff: goes to the top of the visit list
  const other = I.syncFindings([], [f("b")], run, null, day("2026-11-01")).issues[0];
  const pushed = I.act(i3, { kind: "push", note: "Finish this week", due: "2026-11-28" }, reviewer, day("2026-11-23"));
  assert.deepEqual(I.visitOrder([other, pushed]).map((i) => i.key), ["a", "b"]);
  assert.match(I.stuckWhy(pushed, 30, day("2026-11-29")), /Pushed, due/);
  // follow-up log
  const asked = I.act(i0, { kind: "ask", whom: "Manish" }, staff);
  assert.equal(asked.asked[0].whom, "Manish");
  // a visit issue closes at once when done
  const v = I.manualIssue({ area: "cash", title: "Voucher 45 has no signature" }, staff);
  assert.equal(I.act(v, { kind: "done" }, staff).status, "closed");
});

test("handover moves open issues to the new staff member and makes the sheet", () => {
  let issues = I.syncFindings([], [f("a"), f("b", "bank"), f("c")], run, { id: "u1", name: "Ravi" }, day("2026-06-01")).issues;
  issues = issues.map((i) => (i.key === "c" ? I.act(i, { kind: "close" }, reviewer) : i));
  const { issues: moved, sheet } = I.handover(issues, { id: "u1", name: "Ravi" }, { id: "u3", name: "Amit" }, { by: "Admin", pending: ["TDS working Oct-Nov"], contacts: [{ name: "Manish" }] }, day("2026-12-13"));
  assert.deepEqual(moved.filter((i) => i.owner === "u3").map((i) => i.key).sort(), ["a", "b"]);
  assert.equal(moved.find((i) => i.key === "c").owner, "u1", "closed issues keep their history as they were");
  assert.match(moved.find((i) => i.key === "a").events.at(-1).what, /moved to Amit/);
  assert.equal(sheet.open.reduce((t, g) => t + g.count, 0), 2);
  assert.equal(sheet.oldAccessUntil, "2027-01-12");
});

test("15-day report: stuck items, pushed done, agent alert, missing files", () => {
  const s = { ...S.defaultSettings("ADVANTAGE", "Advantage Marketing"), software: "tally+marg", staff: { id: "u1", name: "Ravi", since: "2026-06-01" } };
  let issues = I.syncFindings([], [f("a"), f("b"), f("c")], run, null, day("2026-11-01")).issues;
  issues = issues.map((i) =>
    i.key === "a" ? I.act(I.act(i, { kind: "not_done", reason: "later" }, staff, day("2026-12-02")), { kind: "verdict", ok: false }, reviewer, day("2026-12-03"))
    : i.key === "b" ? I.act(I.act(i, { kind: "push" }, reviewer, day("2026-12-04")), { kind: "close" }, reviewer, day("2026-12-05"))
    : i);
  const files = [{ key: "k", name: "sbi.xlsx", kind: "bank", month: "2026-11", bank: "SBI", size: 1, sha256: "x", from: "agent:PC1", at: "" }];
  const missing = RP.missingFiles(files, s, "2026-11", ["SBI", "HDFC"]);
  assert.deepEqual(missing, ["Bank statement - HDFC", "GSTR-2B (JSON) (MVC downloads)", "Marg sales book", "Final sales", "HSN summary", "GSTR-1 sheet"]);
  const r = RP.report15({ settings: s, issues, from: "2026-12-01", to: "2026-12-15", visits: [{ id: "v", date: "2026-12-05", by: "Ravi", byId: "u1", started: "", checked: ["x"], found: [] }], cashCounts: [], suspense: [], agent: { pcs: [], lastPull: "2026-12-10T10:00:00Z" }, missing: [{ month: "2026-11", files: missing }] }, day("2026-12-16"));
  assert.deepEqual(r.stuck.map((x) => [x.title, x.why]).sort(), [["a", "Reason not accepted"], ["c", "Open for 45 days"]]);
  assert.equal(r.pushedDone.length, 1);
  assert.match(r.agent.alert, /No pull for 6 days/);
  assert.equal(r.visits.length, 1);
  assert.equal(RP.kindOfFolder("Bank Statements\\SBI"), "bank");
  assert.equal(RP.kindOfFolder("marg sales/"), "marg");
  const cl = RP.checklist({ vouched: { total: 10, marked: 10 }, cashCounted: false, ran: ["bank", "registers"], skipped: [], margDone: false });
  assert.deepEqual(cl.filter((c) => c.done).map((c) => c.id), ["vouch", "bank", "suspense", "registers"]);
});

test("sync: same voucher from two PCs once, edits replace, date moves, sweep drops deleted", () => {
  const v = (guid, date, alterId, amount = 100) => ({ guid, alterId, date, type: "Payment", base: "Payment", number: guid, lines: [{ ledger: "Cash", amount: -amount }, { ledger: "Rent", amount }] });
  let m = SY.mergeMonth([], [v("a", "2026-11-02", 5), v("b", "2026-11-03", 6)], undefined, "T1", false);
  assert.equal(m.length, 2);
  assert.equal(m[0].firstSeen, undefined, "the first full pull sets no firstSeen");
  m = SY.mergeMonth(m, [v("a", "2026-11-02", 5), v("c", "2026-11-04", 7)], undefined, "T2", true);
  assert.equal(m.length, 3, "a pulled again from another PC is stored once");
  assert.equal(m.find((x) => x.guid === "c").firstSeen, "T2");
  m = SY.mergeMonth(m, [v("b", "2026-11-03", 9, 250)], undefined, "T3", true);
  assert.equal(m.find((x) => x.guid === "b").lines[1].amount, 250);
  m = SY.mergeMonth(m, [v("b", "2026-11-03", 8, 999)], undefined, "T4", true);
  assert.equal(m.find((x) => x.guid === "b").lines[1].amount, 250, "an older copy never replaces a newer one");
  const ch = [];
  SY.mergeMonth(m, [v("b", "2026-11-03", 9, 250), v("c", "2026-11-04", 12), v("d", "2026-11-05", 13)], undefined, "T5", true, ch);
  assert.deepEqual(ch.map((x) => x.guid), ["c", "d"], "the same copy again is not a change; an edit and a new voucher are");
  let st = SY.noteTouched(SY.emptyState(), "2026-12-16", ch);
  st = SY.noteTouched(st, "2026-12-16", ch);
  assert.equal(st.touched["2026-12-16"].length, 2, "one entry per voucher a day");
  const plan = SY.planMerge({ a: "2026-11", b: "2026-11" }, [v("a", "2026-12-01", 10)]);
  assert.deepEqual([...plan.add.keys()], ["2026-12"]);
  assert.deepEqual([...plan.remove.get("2026-11")], ["a"]);
  const sw = SY.sweepMonth(m, ["a", "c"]);
  assert.deepEqual(sw.dropped.map((x) => x.guid), ["b"]);
  assert.ok(SY.validVoucher(v("a", "2026-11-02", 1)));
  assert.ok(!SY.validVoucher({ guid: "x", date: "02-11-2026", lines: [] }));
});

test("files: month from the name; Claude answer to findings; problem list for the accounts team", async () => {
  const FI = await jiti.import(path.join(root, "src/lib/audit/files.ts"));
  const CL = await jiti.import(path.join(root, "src/lib/audit/claude.ts"));
  assert.equal(FI.guessMonth("SBI Nov 2026.xlsx"), "2026-11");
  assert.equal(FI.guessMonth("GSTR2B_112026.json"), "2026-11");
  assert.equal(FI.guessMonth("sales 2026-11.xlsx"), "2026-11");
  assert.equal(FI.guessMonth("returns_11_2026.csv"), "2026-11");
  assert.equal(FI.guessMonth("statement.xlsx", "2026-12-04T10:00:00Z"), "2026-11");
  assert.equal(FI.safeName("SBI Current A/c"), "SBI Current A_c");
  const m = { company: { name: "X" }, groups: [], ledgers: [{ name: "Security Deposit", parent: "Indirect Expenses", opening: 0 }], at: "" };
  const ans = "```json\n" + JSON.stringify({ format: "mvc-audit-ledgers", points: [{ ledger: "Security Deposit", now: "Indirect Expenses", should: "Deposits (Asset)", why: "refundable" }, { ledger: "Made Up", now: "a", should: "b", why: "c" }] }) + "\n```";
  const r = CL.ledgerAnswer(ans, m);
  assert.equal(r.findings.length, 1, "a ledger Claude made up is dropped");
  assert.match(CL.ledgerAnswer("hello", m).problem, /not Claude/);
  const s = { ...S.defaultSettings("ADVANTAGE", "Advantage Marketing"), contacts: [{ name: "Manish" }] };
  const issues = I.syncFindings([], [{ ...f("a"), voucher: "12", amount: 5000, date: "2026-11-02" }], run, null).issues;
  const text = CL.queryList(issues, s, { by: "Ravi" });
  assert.match(text, /^Manish ji/);
  assert.match(text, /1\. a \(2026-11-02, Vch 12, Rs 5,000\)/);
});

test("audit from: findings dated before the audit start are not raised, and earlier points are left alone", () => {
  const since = "2026-04-01";
  const old = { ...f("old", "bank"), date: "2026-03-20", period: "2026-03" };
  const fresh = { ...f("new", "bank"), date: "2026-04-02", period: "2026-04" };
  const undated = { key: "grp", area: "ledgers", check: "x", severity: "low", title: "wrong group" };
  const opening = { key: "ledgers:opening:Cash", area: "ledgers", check: "opening_differs", severity: "high", title: "opening", date: "2026-03-31", period: "2026-03" };
  const wide = { areas: ["bank", "ledgers"], from: "2025-04-01", to: "2026-11-30", since };
  const r = I.syncFindings([], [old, fresh, undated, opening], wide, null, day("2026-12-01"));
  assert.deepEqual(r.issues.map((i) => i.key).sort(), ["grp", "ledgers:opening:Cash", "new"]);
  // a point of March stored before (the learning period) is not closed or reopened by later runs
  const before = I.syncFindings([], [old], { ...wide, since: undefined }, null, day("2026-11-01")).issues;
  const after = I.syncFindings(before, [], wide, null, day("2026-12-01")).issues;
  assert.equal(after.find((i) => i.key === "old").status, "open");
  assert.equal(I.inFocus(after.find((i) => i.key === "old"), since), false);
  assert.equal(I.inFocus({ source: "visit", date: "2025-05-01" }, since), true); // added by hand: always shown
  assert.equal(I.inFocus({ source: "check", period: "2026-04" }, since), true);
  assert.equal(I.inFocus({ source: "check", period: "2026-03" }, since), false);
  assert.equal(S.defaultSettings("X", "X").auditFrom, since);
});

test("documents register: month by month from the audit start, missing ones flagged", () => {
  const s = { ...S.defaultSettings("X", "X"), software: "tally" };
  const file = (name, kind, month, bank) => ({ key: name, name, kind, month, bank, size: 1, sha256: "", from: "agent:PC1", at: `${month}-28T10:00:00Z`, folder: kind === "bank" ? `Bank Statements/${bank}` : "Other" });
  const files = [file("sbi apr.xlsx", "bank", "2026-04", "SBI"), file("hsn.xlsx", "hsn", "2026-04"), file("note.pdf", "other", "2026-05"), file("sbi mar.xlsx", "bank", "2026-03", "SBI")];
  const reg = RP.docRegister(files, s, ["SBI", "HDFC"], "2026-04", "2026-05");
  assert.deepEqual([...new Set(reg.map((r) => r.month))], ["2026-05", "2026-04"]); // newest first, nothing before the start
  const apr = reg.filter((r) => r.month === "2026-04");
  assert.equal(apr.find((r) => r.bank === "SBI").files.length, 1);
  assert.equal(apr.find((r) => r.bank === "SBI").needed, false);
  assert.equal(apr.find((r) => r.bank === "HDFC").needed, true);
  assert.equal(apr.find((r) => r.kind === "hsn").needed, false);
  assert.ok(!apr.some((r) => r.kind === "other")); // optional kinds only when something came
  assert.equal(reg.find((r) => r.month === "2026-05" && r.kind === "other").files[0].name, "note.pdf");
});
