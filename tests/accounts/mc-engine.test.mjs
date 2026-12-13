// Mangalnath & Clump Desk engine through the window's own runtime (docs/ACCOUNTS.md section 5): Bank + Suspense
// against the fake two-company Tally, the database and files in a fake R2, two people saving at once, and the
// phone link calls with the person's sign-in. Made-up data only.
// Run: GK_PYODIDE_DIR=… GK_WHEELS_DIR=… node --experimental-wasm-jspi --test tests/accounts/mc-engine.test.mjs
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ready, fakeStore, runtime, startMockTally, statement } from "./mc-harness.mjs";

const skip = !ready && "set GK_PYODIDE_DIR and GK_WHEELS_DIR";
let tally, store, rt, http;
const calls = [];

before(async () => {
  if (skip) return;
  tally = await startMockTally();
  store = fakeStore();
  http = async (p) => {
    calls.push(p);
    const body = (o) => ({ status: 200, body: Buffer.from(JSON.stringify(o)).toString("base64"), headers: { "content-type": "application/json" } });
    if (p.url === "/api/desk/suspense") return body({ url: "http://portal.test/s/tok", items: 1 });
    if (p.url === "/api/desk/suspense/answers") return body({ answers: [] });
    return body({ ok: true });
  };
  rt = await runtime(store, { tallyPort: tally.port, http, user: { login: "mv@test", name: "MV", role: "admin" } });
});
after(() => tally?.stop());

test("the window starts with the standard menu and Mangalnath open", { skip }, () => {
  const s = rt.state;
  assert.equal(s.app, "Mangalnath & Clump Desk");
  assert.equal(s.current, "SMC");
  assert.deepEqual(
    s.menu.map((m) => m.key),
    ["home", "sales", "bank", "purchases", "loans", "gst", "reports", "settings", "log", "admin"]
  );
  assert.deepEqual(s.steps.map((x) => x.title), ["① Bring in", "② Check", "③ Post to Tally", "④ Report / Send"]);
  assert.ok(store.dbBytes, "database saved to R2 at the start");
});

test("Tally through the extension; company details read", { skip }, async () => {
  const t = await rt.call("tally_status");
  assert.equal(t.value.state, "loaded");
  const f = await rt.call("read_facts");
  assert.match(f.value.result.SMC, /^read/);
  assert.match(f.value.result.CNC, /^read/);
});

test("Clump's statement is refused while Mangalnath is open", { skip }, async () => {
  const p = await rt.putFile("SMC/inbox/canara.xlsx", statement("555566667777"));
  const r = await rt.call("bank_bring_in", [p]);
  assert.equal(r.value.blocked, true);
  assert.match(r.value.message, /CLUMP/);
});

test("Bank: bring in, check, split, Suspense, post", { skip }, async () => {
  const p = await rt.putFile("SMC/inbox/uco.xlsx", statement());
  const r = await rt.call("bank_bring_in", [p]);
  assert.equal(r.value.added, 6, r.value.message);
  assert.equal(r.value.duplicates, 0);
  assert.equal(r.value.opening_ok, true, r.value.message);
  const rows = (await rt.call("bank_rows")).value;
  const by = (s) => rows.find((x) => x.narration.startsWith(s));
  assert.equal(by("NEFT STONE").ledger, "STONE TRADERS");
  assert.equal(by("NEFT STONE").status, "green");
  await rt.call("bank_suspense", [[by("MPAYIMPS").id]]);
  await rt.call("bank_split", [by("NEFT CMS999").id, "CITY CORPORATION", 100000, { "TDS RECEIVABLE": 2000, "GST TDS RECEIVABLE": 2000, "SECURITY DEPOSIT (CITY WORKS)": 5000, "WITHHELD WITH CITY": 1000 }]);
  await rt.call("bank_set_ledger", [[by("UPI/6201").id], "RAM LABOUR", true]);
  await rt.call("bank_accept", [[by("12345:Int").id]]);
  const ready = (await rt.call("bank_rows")).value.filter((x) => x.status === "green");
  assert.equal(ready.length, 6);
  const post = await rt.call("bank_post", [ready.map((x) => x.id)]);
  assert.equal(post.value.posted, 6, JSON.stringify(post.value));
  const tie = await rt.call("bank_tie_up");
  assert.equal(tie.value.ok, true, tie.value.message);
});

test("Suspense: list to R2, phone link with the person's sign-in", { skip }, async () => {
  const r = await rt.call("sus_refresh");
  assert.equal(r.value.found, 3);
  const l = await rt.call("sus_make_list");
  assert.match(l.value.xlsx, /SMC_Suspense_\d{4}-\d{2}\.xlsx$/);
  assert.ok([...store.files.keys()].some((k) => /^SMC\/reports\/SMC_Suspense_/.test(k)), "the list is saved in R2");
  const pub = await rt.call("sus_publish");
  assert.equal(pub.value.url, "http://portal.test/s/tok");
  const sent = calls.find((c) => c.url === "/api/desk/suspense");
  assert.equal(sent.headers["X-Accounts-Desk"], "mc-smc");
  assert.ok(!sent.headers.Authorization, "no key in the portal");
});

test("two people at once: both changes kept", { skip }, async () => {
  const rt2 = await runtime(store, { tallyPort: tally.port, http, user: { login: "b@test", name: "Second", role: "staff" } });
  const a = (await rt.call("sus_items")).value[0];
  const b = (await rt2.call("sus_items")).value[1];
  await rt.call("sus_answer", [a.id, "Stone traders advance"]);
  await rt2.call("sus_answer", [b.id, "Ram labour"]);
  await rt.call("bank_rows");
  const after = (await rt.call("sus_items")).value.filter((i) => i.status === "ANSWERED");
  assert.equal(after.length, 2, "the second person's answer was not lost");
});

test("switch to Clump: its own rows; Mangalnath's kept", { skip }, async () => {
  const s = await rt.call("switch", ["CNC"]);
  assert.equal(s.value.current, "CNC");
  assert.equal((await rt.call("bank_rows")).value.length, 0);
  await rt.call("switch", ["SMC"]);
  assert.equal((await rt.call("bank_rows")).value.length, 6);
});
