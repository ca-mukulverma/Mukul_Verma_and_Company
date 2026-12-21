// Advitiya Imaging Desk engine through the window's own runtime (docs/ACCOUNTS.md section 6): the same Pyodide
// runtime as Mangalnath & Clump with the client pack "advitiya", against the fake Tally (MOCK_CLIENT=advitiya),
// the database and files in a fake R2. Made-up data only. The full engine logic is tested in CPython by
// tests/accounts/advitiya_engine_test.py; this proves the window path (Pyodide, openpyxl, R2 saving).
// Run: GK_PYODIDE_DIR=… GK_WHEELS_DIR=… node --experimental-wasm-jspi --test tests/accounts/advitiya-engine.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ready, fakeStore, root, runtime, startMockTally, PYTHON } from "./mc-harness.mjs";

const skip = !ready && "set GK_PYODIDE_DIR and GK_WHEELS_DIR";
let tally, store, rt;

function sheet(kind) {
  const out = path.join(os.tmpdir(), `adv-${kind}-${process.pid}.${kind === "rps" ? "pdf" : "xlsx"}`);
  execFileSync(PYTHON, [path.join(root, "tests/accounts/advitiya_make_sheets.py"), out, kind]);
  return new Uint8Array(fs.readFileSync(out));
}

before(async () => {
  if (skip) return;
  tally = await startMockTally("advitiya");
  store = fakeStore();
  rt = await runtime(store, { tallyPort: tally.port, pack: "advitiya", user: { login: "mv@test", name: "MV", role: "admin" } });
});
after(() => tally?.stop());

test("the window opens Advitiya with its own menu (no GST)", { skip }, () => {
  const s = rt.state;
  assert.equal(s.app, "Advitiya Imaging Desk");
  assert.equal(s.current, "AIM");
  assert.deepEqual(
    s.menu.map((m) => m.key),
    ["home", "sales", "bank", "purchases", "loans", "tds", "payroll", "reports", "settings", "log", "admin"]
  );
  assert.ok(s.menu.filter((m) => m.stepped).every((m) => m.ready));
  assert.equal(s.contact, "Dr. Rajeev Misra");
  assert.ok(store.dbBytes, "database saved to R2 at the start");
});

test("Day Sheet: cash / UPI / split / Madhuban credit, posted once", { skip }, async () => {
  assert.equal((await rt.call("tally_status")).value.state, "loaded");
  await rt.call("refresh_masters");
  const p = await rt.putFile("AIM/inbox/daysheet.xlsx", sheet("daysheet"));
  const r = await rt.call("mod_bring_in", ["sales", p]);
  assert.match(r.value.message, /1 day/);
  let [day] = (await rt.call("mod_rows", ["sales"])).value;
  assert.deepEqual([day.cash, day.upi, day.credit], [900, 1300, 1500]);
  await rt.call("mod_accept", ["sales", [day.id]]);
  [day] = (await rt.call("mod_rows", ["sales"])).value;
  assert.equal(day.status, "green", day.reason);
  const posted = await rt.call("mod_post", ["sales", [day.id]]);
  assert.deepEqual(posted.value, { posted: 1, failed: [] });
  await rt.call("mod_bring_in", ["sales", p]);
  [day] = (await rt.call("mod_rows", ["sales"])).value;
  assert.equal(day.status, "grey");
});

test("salary sheet and the Home status", { skip }, async () => {
  const p = await rt.putFile("AIM/inbox/salary.xlsx", sheet("salary"));
  const need = await rt.call("mod_bring_in", ["payroll", p]);
  assert.equal(need.value.need.name, "month");
  await rt.call("mod_bring_in", ["payroll", p], { month: "2026-11" });
  const [row] = (await rt.call("mod_rows", ["payroll"])).value;
  assert.equal(row.amount, 15000);
  const home = (await rt.call("home")).value[0];
  assert.equal(home.pending.find((x) => x.module === "sales").posted_upto, "2026-11-02");
});

test("reports are files in R2", { skip }, async () => {
  const r = await rt.call("mod_report", ["purchases", "template", {}]);
  assert.ok(r.files.some((f) => f.startsWith("AIM/reports/")), JSON.stringify(r.files));
  assert.ok([...store.files.keys()].some((k) => k.includes("Voucher_template")));
});

test("a lender's PDF schedule is read in the window; only this year's instalments", { skip }, async () => {
  const p = await rt.putFile("AIM/inbox/rps.pdf", sheet("rps"));
  const r = await rt.call("mod_bring_in", ["loans", p], { lender: "Bajaj Finance Loan" });
  assert.match(r.value.message, /1 instalment\(s\) before 2026-04-01 not taken/, r.value.message);
  const rows = (await rt.call("mod_rows", ["loans"])).value;
  assert.deepEqual(rows.map((x) => [x.date, x.amount]), [["2026-09-02", 2900]]);
});
