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

test("every screen of the window gets its data (webui)", { skip }, async () => {
  const tally = await startMockTally();
  try {
    const store = fakeStore();
    const rt = await runtime(store, { tallyPort: tally.port, user: { login: "mv", name: "MV", role: "admin" } });
    const ok = async (name, args = []) => {
      try {
        return (await rt.call(name, args)).value;
      } catch (e) {
        assert.fail(`${name}: ${e.message ?? e}`);
      }
    };
    const t = await ok("webui.ui_text");
    assert.ok(Object.keys(t.BUTTONS).length > 50);
    assert.ok((await ok("webui.settings"))._version);
    assert.equal((await ok("webui.status")).tally, true);
    assert.ok((await ok("webui.home")).hello);
    const form = await ok("webui.order_form");
    assert.ok(form.customers.length > 10);
    const oid = (await ok("webtest.ready_order"));
    const lists = await ok("webui.billing_lists", ["All", ""]);
    assert.ok(lists.orders.some((o) => o.id === oid));
    const o = (await rt.q("SELECT * FROM orders WHERE id=?", [oid]))[0];
    assert.match((await ok("webui.order_calc", [o])).calc, /Total ₹ 1,88,054\.00/);
    assert.deepEqual((await ok("webui.order_check", [o, "READY"])).hard, []);
    assert.ok((await ok("webui.order_preview", [o])).endsWith(".pdf"));
    await ok("webui.order_copy", [oid]);
    const days = (await ok("webui.billing_lists", ["All", ""])).days;
    await ok("webui.add_all_days");
    await ok("webui.full_month", ["2026-10"]);
    const res = (await ok("webui.order_form")).resources[0];
    await ok("webui.days_calc", [{ resource: res, month: "2026-10", days: 31, ot_days: 0 }]);
    await ok("webui.po_kinds");
    await ok("webui.po_preview", ["INSTALMENTS", 120000, 12, "2026-11-01", null, "Monthly"]);
    const pid = await ok("webui.po_save", [{ customer: form.customers[0], po_no: "TEST-PO-1", kind: "INSTALMENTS", value: 120000, bills_planned: 12, frequency: "Monthly", first_bill: "2026-11-01" }, []]);
    await ok("webui.po_get", [pid]);
    await ok("webui.po_bills_text", ["TEST-PO-1"]);
    const ap = await ok("webui.approve_list", [true]);
    assert.match(ap.next, /^GTPL\/26-27\/\d{3}$/);
    const row = ap.rows.find((r) => r.id === oid);
    assert.ok((await ok("webui.draft_for", [row.table, row.id])).endsWith(".pdf"));
    const posted = await ok("webui.post_invoices", [[[row.table, row.id]]]);
    assert.ok(posted[0][0], posted[0][1]);
    const ob = await ok("webui.outbox", [false]);
    assert.equal(ob.length, 1);
    assert.ok(await ok("webui.reprint", [ob[0].id]));
    await ok("webui.outbox_mark", [[ob[0].id]]);
    const accs = await ok("webui.bank_accounts");
    assert.ok(accs.length);
    await ok("webui.bank_lines", [accs[0].id, "All"]);
    await ok("webui.refresh_tally_bank");
    await ok("webui.green_summary", [accs[0].id]);
    await ok("webui.purchases");
    await ok("webui.purchase_form", [null]);
    const per = await ok("webui.periods");
    await ok("webui.gst_inputs");
    await ok("webui.gst2b", ["All"]);
    await ok("webui.ledger_choices_2b");
    await ok("webui.guide_2b", [""]);
    const g = await ok("webui.run_gst", per.last_q);
    assert.ok(g.path.endsWith(".xlsx"));
    const td = await ok("webui.run_tds", [...per.fy, null]);
    assert.ok(td.path.endsWith(".xlsx"));
    await ok("webui.mis_last");
    const mis = await ok("webui.run_mis", per.fy);
    assert.ok(mis.view);
    for (const tb of ["customers", "resources", "bank_accounts", "bank_rules", "vendor_tds", "recurring_bills", "employees"]) await ok("webui.master_rows", [tb]);
    const ba = await ok("webui.master_rows", ["bank_accounts"]);
    assert.ok(!("pdf_password" in ba[0]), "bank PDF password never shown");
    const sp = await ok("webui.settings_page");
    assert.ok(sp.rows.length > 20);
    await ok("webui.tally_test");
    await ok("webui.check_ledgers");
    await ok("webui.missing_ledgers");
    await ok("webui.log_rows");
    await ok("webui.suspense_list", ["All"]);
    await ok("webui.checks_list", ["All"]);
    const months = await ok("webui.close_months");
    await ok("webui.close_view", [months[0][0]]);
    await ok("webui.inbox", [false]);
    await ok("memory.listing");
    await ok("webui.payroll_months");
    await ok("webui.payroll_view", [months[0][0]]);
    const rv = await ok("webui.rules_view", ["2026-12-01", "PF"]);
    assert.ok(rv.rows.length);
    await ok("webui.rule_head", [rv.rows[0]]);
    await ok("webui.rule_history", [rv.rows[0].key]);
    const tbs = await ok("webui.admin_tables");
    await ok("webui.admin_table", [tbs[0]]);
    await ok("webui.fresh_counts");
    await ok("webui.daily_jobs");
  } finally {
    tally.stop();
  }
});
