// The Advitiya Imaging Desk window in a real browser (Chromium), driven like staff would (docs/ACCOUNTS.md section 6):
// every screen opens with no error; Home shows where the books stand; a Day Sheet brought in, an unclear bill chosen
// as cash, checked and posted; the UPI tie-up; the voucher template; a question for the client; the ledger map.
// The screens are the real ones (src/components/accounts/advitiya + mc); the engine is the real one in Node with the
// fake Tally (MOCK_CLIENT=advitiya), reached over HTTP. Made-up data only.
// Run: GK_PYODIDE_DIR=… GK_WHEELS_DIR=… node tests/accounts/advitiya-window-ui.mjs [shots-dir]   (Playwright needed)
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { root, ready, fakeStore, runtime, startMockTally, freePort, PYTHON } from "./mc-harness.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
if (!ready) {
  console.log("skip: set GK_PYODIDE_DIR and GK_WHEELS_DIR");
  process.exit(0);
}
const shots = process.argv[2];
if (shots) fs.mkdirSync(shots, { recursive: true });

const out = await build({
  entryPoints: [path.join(root, "tests/accounts/advitiya-window-entry.tsx")],
  bundle: true,
  write: false,
  format: "esm",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
  alias: { "@": path.join(root, "src") },
  plugins: [
    {
      name: "test-engine",
      setup(b) {
        b.onResolve({ filter: /gudakesa\/engine$|^\.\/engine$/ }, (a) =>
          /accounts[\\/](mc|gudakesa|advitiya)/.test(a.importer) ? { path: path.join(root, "tests/accounts/mc-window-engine.ts") } : undefined
        );
      },
    },
  ],
  logLevel: "error",
});
const js = out.outputFiles[0].text;

const tally = await startMockTally("advitiya");
const store = fakeStore();
const rt = await runtime(store, { tallyPort: tally.port, pack: "advitiya", user: { login: "mv@test", name: "MV", role: "admin" } });
const sheet = (kind) => {
  const f = path.join(os.tmpdir(), `adv-ui-${kind}-${process.pid}.xlsx`);
  execFileSync(PYTHON, [path.join(root, "tests/accounts/advitiya_make_sheets.py"), f, kind]);
  return f;
};

const body = (req) =>
  new Promise((res) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => res(s ? JSON.parse(s) : {}));
  });
const port = await freePort();
const server = http.createServer(async (req, res) => {
  const send = (code, obj, type = "application/json") => {
    res.writeHead(code, { "Content-Type": type });
    res.end(typeof obj === "string" ? obj : JSON.stringify(obj));
  };
  try {
    if (req.url === "/") return send(200, '<!doctype html><html><body style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body></html>', "text/html");
    if (req.url === "/app.js") return send(200, js, "text/javascript");
    if (req.url.startsWith("/api/accounts/advitiya/me")) return send(200, { id: "u1", name: "MV", email: "mv@test", role: "admin" });
    const b = await body(req);
    if (req.url === "/t/state") return send(200, { ok: true, value: (await rt.call("state")).value });
    if (req.url === "/t/call") {
      const r = await rt.call(b.name, b.args, b.kwargs);
      return send(200, { ok: true, value: { value: r.value, files: r.files } });
    }
    if (req.url === "/t/put") return send(200, { ok: true, value: await rt.putFile(b.rel, Buffer.from(b.b64, "base64")) });
    if (req.url === "/t/get") {
      const f = await rt.getFile(b.path);
      return send(200, { ok: true, value: f ? Buffer.from(f).toString("base64") : null });
    }
    send(404, { ok: false, error: "not found" });
  } catch (e) {
    send(200, { ok: false, error: String(e?.message ?? e) });
  }
});
server.listen(port);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`page error: ${e.message}`));
page.on("console", (m) => m.type() === "error" && !/favicon|Failed to load resource/.test(m.text()) && errors.push(`console: ${m.text()}`));
let failed = 0;
let shot = 0;
const snap = async (name) => shots && page.screenshot({ path: path.join(shots, `${String(++shot).padStart(2, "0")}-${name}.png`) });
const ok = (cond, what) => {
  console.log(`${cond ? "✔" : "✖"} ${what}`);
  if (!cond) failed++;
};
const modalText = async () => (await page.locator(".gk-modal-body").last().innerText().catch(() => "")).replace(/\s+/g, " ");
const clickModal = async (name) => page.locator(".gk-modal-foot").last().getByRole("button", { name, exact: true }).click();
const settle = (ms = 1200) => page.waitForTimeout(ms);
const noProblem = async (what) => {
  const bad = await page.locator(".gk-modal-title", { hasText: /^(Problem|Could not finish)$/ }).count();
  if (bad) {
    console.log(`✖ ${what}: ${(await modalText()).slice(0, 300)}`);
    failed++;
    await clickModal("OK");
  } else console.log(`✔ ${what}`);
  if (errors.length) {
    console.log(errors.splice(0).map((e) => "   " + e).join("\n"));
    failed++;
  }
};

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector(".gk-nav", { timeout: 90000 });
await settle(2000);
ok((await page.locator(".mc-top").innerText()).includes("ADVITIYA IMAGING AND MEDICAL SYSTEMS P Ltd 2024-2025"), "company bar shows Advitiya");
ok(/loaded/.test(await page.locator(".mc-top").innerText()), "Tally status: loaded");
ok((await page.getByRole("button", { name: /Switch company/ }).count()) === 0, "one company: no switch button");
const menu = await page.locator(".gk-nav").allInnerTexts();
ok(menu.map((m) => m.replace(/^\S+\s+/, "").trim()).join("|") === "Home|Sales|Bank|Purchases & 2B|Loans|TDS|Payroll|Reports & Send|Settings|Activity log|Users & admin", `standard menu without GST: ${menu.map((m) => m.trim()).join(" | ")}`);
ok(/Where the books stand/.test(await page.locator(".gk").innerText()) && /in Tally for April–May 2026 only/i.test(await page.locator(".gk").innerText()), "Home: pending work from the status sheet");
await snap("home");
for (let i = 0; i < menu.length; i++) {
  await page.locator(".gk-nav").nth(i).click();
  await settle();
  await snap(`screen-${i + 1}`);
  await noProblem(`screen ${menu[i].replace(/\s+/g, " ").trim()}`);
}

// Sales ① Bring in the Day Sheet
await page.locator(".gk-nav", { hasText: "Sales" }).click();
await settle();
const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Bring in the Day Sheet…" }).click()]);
await chooser.setFiles(sheet("daysheet5"));
await page.waitForSelector(".gk-table tbody tr", { timeout: 90000 });
await settle();
const rows = page.locator(".gk-table tbody tr");
ok((await rows.count()) === 1, `one day on ② Check (${await rows.count()})`);
await noProblem("Day Sheet brought in");
await rows.first().click();
await settle(400);
await snap("sales-day");
ok(/#5/.test(await page.locator(".gk-card").last().innerText()), "the unclear bill #5 is pointed out");
// bill #5 is cash
await page.getByRole("button", { name: "Bill: cash / UPI / credit…" }).click();
await page.waitForSelector(".gk-modal-title", { timeout: 10000 });
await snap("bill-box");
await clickModal("OK");
await settle();
await rows.first().click();
await page.getByRole("button", { name: "Accept (checked)" }).click();
await settle();
await snap("sales-ready");
ok(/\(1\)/.test(await page.locator(".mc-post").innerText()), "Post button counts 1 ready day");
await page.locator(".mc-post").click();
await page.getByRole("button", { name: "Yes" }).click();
await page.waitForSelector(".gk-modal-title:text('Post to Tally')", { timeout: 90000 });
ok(/Posted: 1/.test(await modalText()), `posted from the window: ${(await modalText()).slice(0, 80)}`);
await clickModal("OK");
await settle();

// ④ UPI tie-up
await page.getByRole("button", { name: "④ Report / Send" }).click();
await settle();
await page.getByRole("button", { name: "UPI tie-up for a month (UPI charges)" }).click();
await page.locator(".gk-modal input").first().fill("2026-11");
await clickModal("OK");
await page.waitForSelector(".gk-modal-title:text('UPI tie-up for a month (UPI charges)')", { timeout: 60000 });
ok(/UPI sales put in \(Dr\): 1,300.00.*bank statement first/.test(await modalText()), `UPI tie-up waits for the bank: ${(await modalText()).slice(0, 160)}`);
await snap("upi-tieup");
await clickModal("OK");
await settle();

// Purchases: template + prompt, then the vouchers
await page.locator(".gk-nav", { hasText: "Purchases" }).click();
await settle();
const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByRole("button", { name: /Excel template/ }).click()]);
ok(/^AIM_Voucher_template_blank\.xlsx$/.test(dl.suggestedFilename()), `template downloaded: ${dl.suggestedFilename()}`);
await page.waitForSelector(".gk-modal-title", { timeout: 20000 });
await clickModal("OK");
const [ch2] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Bring in the voucher Excel…" }).click()]);
await ch2.setFiles(sheet("vouchers"));
await page.waitForSelector(".gk-table tbody tr", { timeout: 90000 });
await settle();
await snap("vouchers");
ok((await page.locator(".gk-table tbody tr").count()) === 2, "2 vouchers on ② Check");
await noProblem("vouchers brought in");

// Reports & Send: a question
await page.locator(".gk-nav", { hasText: "Reports" }).click();
await settle();
await page.getByRole("button", { name: "Add question…" }).click();
await page.locator(".gk-modal textarea").first().fill("Voucher 14: what is the misc item of 90?");
await clickModal("OK");
await settle();
ok(/misc item/.test(await page.locator(".gk-table").last().innerText()), "question listed");
await snap("reports");
await noProblem("Reports & Send");

// Settings: ledger map
await page.locator(".gk-nav", { hasText: "Settings" }).click();
await settle(1500);
ok(/UPI A\/c/.test(await page.locator(".gk").innerText()), "ledger map shows UPI A/c");
await snap("settings");
await noProblem("Settings");

await browser.close();
server.close();
tally.stop();
console.log(failed ? `${failed} problem(s)` : "the window works end to end");
process.exit(failed ? 1 : 0);
