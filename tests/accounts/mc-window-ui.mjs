// The Mangalnath & Clump Desk window in a real browser (Chromium), driven like staff would: every screen opens with
// no error; company details read; a statement brought in; Suspense, ★ split receipt, ledger choice; Post; the
// Suspense list; company switch. The screens are the real ones (src/components/accounts/mc); the engine is the real
// one in Node with the fake Tally (mc-harness.mjs), reached over HTTP. Made-up data only.
// Run: GK_PYODIDE_DIR=… GK_WHEELS_DIR=… node tests/accounts/mc-window-ui.mjs [shots-dir]   (Playwright needed)
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { root, ready, fakeStore, runtime, startMockTally, freePort, statement } from "./mc-harness.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
if (!ready) {
  console.log("skip: set GK_PYODIDE_DIR and GK_WHEELS_DIR");
  process.exit(0);
}
const shots = process.argv[2];
if (shots) fs.mkdirSync(shots, { recursive: true });

const out = await build({
  entryPoints: [path.join(root, "tests/accounts/mc-window-entry.tsx")],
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
          /accounts[\\/](mc|gudakesa)/.test(a.importer) ? { path: path.join(root, "tests/accounts/mc-window-engine.ts") } : undefined
        );
      },
    },
  ],
  logLevel: "error",
});
const js = out.outputFiles[0].text;

const tally = await startMockTally();
const store = fakeStore();
const rt = await runtime(store, { tallyPort: tally.port, user: { login: "mv@test", name: "MV", role: "admin" } });
const stmtFile = path.join(os.tmpdir(), `mc-ui-uco-${process.pid}.xlsx`);
fs.writeFileSync(stmtFile, statement());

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
    if (req.url.startsWith("/api/accounts/mc/me")) return send(200, { id: "u1", name: "MV", email: "mv@test", role: "admin" });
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
ok((await page.locator(".mc-top").innerText()).includes("SHRI MANGALNATH CONSTRUCTIONS"), "company bar shows Mangalnath");
ok(/loaded/.test(await page.locator(".mc-top").innerText()), "Tally status: loaded");
const menu = await page.locator(".gk-nav").allInnerTexts();
ok(menu.map((m) => m.replace(/^\S+\s+/, "").trim()).join("|") === "Home|Sales|Bank|Purchases & 2B|Loans|GST|Reports & Send|Settings|Activity log|Users & admin", `standard menu: ${menu.map((m) => m.trim()).join(" | ")}`);
for (let i = 0; i < menu.length; i++) {
  await page.locator(".gk-nav").nth(i).click();
  await settle();
  await snap(`screen-${i + 1}`);
  await noProblem(`screen ${menu[i].replace(/\s+/g, " ").trim()}`);
}

// Settings: read company details from Tally
await page.locator(".gk-nav", { hasText: "Settings" }).click();
await settle();
await page.getByRole("button", { name: "Read company details from Tally" }).click();
await page.waitForSelector(".gk-modal-title:text('Company details')", { timeout: 60000 });
ok(/SMC: read.*CNC: read/.test(await modalText()), "company details read for both companies");
await clickModal("OK");
await settle();

// Bank ① Bring in
await page.locator(".gk-nav", { hasText: "Bank" }).click();
await settle();
const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Bring in a statement…" }).click()]);
await chooser.setFiles(stmtFile);
await page.waitForSelector(".gk-table tbody tr", { timeout: 90000 });
await settle();
await snap("bank-check");
const rows = page.locator(".gk-table tbody tr");
ok((await rows.count()) === 6, `6 lines on ② Check (${await rows.count()})`);
await noProblem("statement brought in");
const row = (text) => rows.filter({ hasText: text }).first();

// ② Check: Suspense, ledger, accept, split
await row("MPAYIMPS").click();
await page.getByRole("button", { name: "Send to Suspense" }).click();
await settle();
await row("UPI/6201").click();
await page.getByRole("button", { name: "Choose ledger…" }).click();
await page.locator(".gk-modal input").first().fill("RAM LABOUR");
await clickModal("OK");
await settle();
await row("Int.Coll").click();
await page.getByRole("button", { name: "Accept suggestion" }).click();
await settle();
await row("CMS999").click();
await page.getByRole("button", { name: /Split/ }).click();
await page.waitForSelector(".gk-modal-title:text('★ Split receipt')");
const nums = page.locator(".gk-modal input[type=number]");
await nums.nth(0).fill("100000");
for (const [i, v] of [[1, "2000"], [2, "2000"], [3, "5000"], [4, "1000"]]) await nums.nth(i).fill(v);
await settle(400);
await snap("split");
ok(/Gross − deductions = amount received/.test(await modalText()), "split adds up on screen");
await clickModal("Save split");
await settle();
await snap("bank-ready");
const greens = await page.locator(".mc-post").innerText();
ok(/\(6\)/.test(greens), `Post button counts 6 ready lines (${greens})`);

// ③ Post
await page.locator(".mc-post").click();
await page.getByRole("button", { name: "Yes" }).click();
await page.waitForSelector(".gk-modal-title:text('Post to Tally')", { timeout: 90000 });
const posted = await modalText();
ok(/Posted: 6/.test(posted), `posted from the window: ${posted.slice(0, 120)}`);
await clickModal("OK");
await settle();

// ④ Report / Send: tie-up, Suspense list
await page.getByRole("button", { name: "④ Report / Send" }).click();
await settle();
await page.getByRole("button", { name: "Check closing balance with Tally" }).click();
await page.waitForSelector(".gk-modal-title:text('Balance tie-up')", { timeout: 60000 });
ok(/✓ .*matches/.test(await modalText()), `tie-up: ${(await modalText()).slice(0, 140)}`);
await clickModal("OK");
await page.getByRole("button", { name: "Read Suspense entries from Tally" }).click();
await settle(2500);
const susRows = await page.locator(".gk-table tbody tr").count();
ok(susRows === 3, `3 Suspense entries listed (${susRows})`);
const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByRole("button", { name: "Make list (Excel + PDF)" }).click()]);
ok(/^SMC_Suspense_\d{4}-\d{2}\.xlsx$/.test(dl.suggestedFilename()), `list downloaded: ${dl.suggestedFilename()}`);
await page.waitForSelector(".gk-modal-title:text('Suspense list')", { timeout: 60000 });
await snap("suspense-list");
await clickModal("OK");
await settle();
await noProblem("Report / Send");

// Switch company
await page.getByRole("button", { name: /Switch company/ }).click();
await page.locator(".gk-modal button", { hasText: "CLUMP & COPPICE PRIVATE LIMITED" }).click();
await settle(300);
await snap("switch-flash");
await settle(1500);
ok((await page.locator(".mc-top").innerText()).includes("CLUMP & COPPICE PRIVATE LIMITED"), "switched to Clump");
ok((await page.locator(".gk-nav.on").innerText()).includes("Home"), "lands on Home");
await snap("clump-home");
await noProblem("after switch");

await browser.close();
server.close();
tally.stop();
console.log(failed ? `${failed} problem(s)` : "the window works end to end");
process.exit(failed ? 1 : 0);
