import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { ready, fakeStore, runtime, startMockTally } from "./gk-harness.mjs";

// The Gudakesa Desk engine in the portal (docs/ACCOUNTS.md): golden invoices,
// posting to the fake Tally, saving to "R2", two people at once.
// Run: GK_PYODIDE_DIR=… GK_WHEELS_DIR=… node --experimental-wasm-jspi --test tests/accounts/

const skip = ready ? false : "set GK_PYODIDE_DIR and GK_WHEELS_DIR (see docs/ACCOUNTS.md)";

test("golden invoice values stay exact", { skip }, async () => {
  const store = fakeStore();
  const rt = await runtime(store);
  const cases = await rt.call("webtest.golden");
  for (const c of cases.value) assert.ok(c.ok, `${c.name}: total ${c.total} want ${c.want}, round off ${c.round_off} want ${c.want_ro}`);
  assert.ok(store.dbBytes, "database saved to R2 at start");
});

test("post to Tally, PDF and caption saved, numbering from Tally", { skip }, async () => {
  const tally = await startMockTally();
  try {
    const store = fakeStore();
    const rt = await runtime(store, { tallyPort: tally.port });
    const oid = (await rt.call("webtest.ready_order")).value;
    const res = await rt.call("services.post_invoices", [[["orders", oid]]]);
    const r = res.value[0];
    assert.ok(r.ok, r.msg);
    assert.match(r.number, /^GTPL\/26-27\/\d{3}$/);
    assert.ok(res.files.some((f) => f.startsWith("outbox/") && f.endsWith(".pdf")), "invoice PDF saved to R2");
    assert.ok(res.files.some((f) => f.endsWith("_whatsapp.txt")), "caption saved");
    const inv = await rt.q("SELECT number, total FROM invoices");
    assert.equal(inv.length, 1);
    assert.equal(inv[0].total, 188054);
    const log = fs.readFileSync(tally.log, "utf-8");
    assert.match(log, /<VOUCHER VCHTYPE="Sales" ACTION="Create"/);
    // the PDF can be read back (another day, another person: fetched from R2)
    const rt2 = await runtime(store, { tallyPort: tally.port });
    const pdf = await rt2.getFile(r.pdf);
    assert.ok(pdf && pdf.length > 10000 && String.fromCharCode(...pdf.slice(0, 4)) === "%PDF");
  } finally {
    tally.stop();
  }
});

test("two people at once: both changes kept", { skip }, async () => {
  const store = fakeStore();
  const a = await runtime(store, { user: { login: "a", name: "Asha", role: "staff" } });
  const b = await runtime(store, { user: { login: "b", name: "Bala", role: "reviewer" } });
  await a.call("webtest.set_setting", ["Invoice Prefix", "GTPL/26-27/"]);
  await a.call("webtest.add_note", ["from A"]);
  // B had loaded before A saved: B's save meets A's copy, takes it and puts B's change on top
  await b.call("webtest.add_note", ["from B"]);
  const c = await runtime(store);
  const notes = (await c.q("SELECT detail FROM log WHERE action='TEST' ORDER BY id")).map((r) => r.detail);
  assert.deepEqual(notes, ["from A", "from B"]);
  const who = (await c.q("SELECT user FROM log WHERE action='TEST' ORDER BY id")).map((r) => r.user);
  assert.deepEqual(who, ["Asha", "Bala"]);
});
