// The Gudakesa Desk window in a real browser (Chromium): every screen opens, the main dialogs open, and no
// screen shows an error. The screens are the real ones (src/components/accounts/gudakesa); the engine is the real
// one, run in Node with the fake Tally (gk-harness.mjs) and reached over HTTP instead of the browser worker.
// Run: GK_PYODIDE_DIR=… GK_WHEELS_DIR=… node --experimental-wasm-jspi tests/accounts/window-ui.mjs [shots-dir]
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { root, ready, fakeStore, runtime, startMockTally, freePort } from "./gk-harness.mjs";

// Playwright: the project's own, or the one installed on the machine
const { chromium } = createRequire(import.meta.url)("playwright");

if (!ready) {
  console.log("skip: set GK_PYODIDE_DIR and GK_WHEELS_DIR");
  process.exit(0);
}
const shots = process.argv[2];
if (shots) fs.mkdirSync(shots, { recursive: true });

const out = await build({
  entryPoints: [path.join(root, "tests/accounts/window-entry.tsx")],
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
        b.onResolve({ filter: /^\.\/engine$/ }, (a) => (a.importer.includes("accounts/gudakesa") ? { path: path.join(root, "tests/accounts/window-engine.ts") } : undefined));
      },
    },
  ],
  logLevel: "error",
});
const js = out.outputFiles[0].text;

const tally = await startMockTally();
const store = fakeStore();
const rt = await runtime(store, { tallyPort: tally.port, user: { login: "mv@test", name: "MV", role: "admin" } });
await rt.call("webtest.ready_order");

const body = (req) => new Promise((res) => {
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
    if (req.url.startsWith("/api/accounts/gudakesa/me")) return send(200, { id: "u1", name: "MV", email: "mv@test", role: "admin" });
    if (req.url.startsWith("/api/accounts/access")) return send(200, { people: [] });
    const b = await body(req);
    if (req.url === "/t/call") {
      const r = await rt.call(b.name, b.args, b.kwargs);
      return send(200, { ok: true, value: { value: r.value, files: r.files } });
    }
    if (req.url === "/t/q") return send(200, { ok: true, value: await rt.q(b.sql, b.args) });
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

const NAV = ["home", "inbox", "billing", "approve", "outbox", "bank", "suspense", "purchases", "payroll", "gst", "tds", "checks", "close", "mis", "masters", "rules", "settings", "log", "admin"];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
const errors = [];
page.on("pageerror", (e) => errors.push(`page error: ${e.message}`));
page.on("console", (m) => m.type() === "error" && !/favicon|Failed to load resource/.test(m.text()) && errors.push(`console: ${m.text()}`));
let failed = 0;
const check = async (what) => {
  const bad = await page.locator(".gk-modal-title", { hasText: /^(Problem|Could not finish)$/ }).count();
  if (bad) {
    const text = await page.locator(".gk-modal-body").last().innerText();
    console.log(`✖ ${what}: ${text.slice(0, 300)}`);
    failed++;
    await page.locator(".gk-modal-foot button").last().click();
  } else console.log(`✔ ${what}`);
  if (errors.length) {
    console.log(errors.splice(0).map((e) => "   " + e).join("\n"));
    failed++;
  }
};
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector(".gk-nav", { timeout: 60000 });
const settle = () => page.waitForTimeout(1500);
for (const [i, key] of NAV.entries()) {
  await page.locator(".gk-nav").nth(i).click();
  await settle();
  if (shots) await page.screenshot({ path: path.join(shots, `${String(i + 1).padStart(2, "0")}-${key}.png`) });
  await check(`screen ${key}`);
}
// dialogs
const open = async (navIndex, button, tab) => {
  await page.locator(".gk-nav").nth(navIndex).click();
  await settle();
  if (tab) await page.getByRole("button", { name: tab, exact: true }).click();
  await page.getByRole("button", { name: button, exact: true }).first().click();
  await settle();
};
const closeModal = async () => {
  const c = page.locator(".gk-modal-foot").last().getByRole("button", { name: /^(Cancel|Close|OK)$/ });
  if (await c.count()) await c.first().click();
  await page.waitForTimeout(300);
};
for (const [nav, btn, tab, name] of [
  [2, "+ Type an order", null, "order"],
  [2, "+ Days for a month", "Resource days (Microgenesis)", "days"],
  [2, "+ Add PO", "POs billed in parts", "po"],
  [2, "Read PO with Claude", null, "claude-po"],
  [7, "+ Manual entry", null, "purchase"],
  [5, "What the Desk has learnt…", null, "learnt"],
  [15, "Change for this office…", null, "rule (no row: nothing)"],
]) {
  await open(nav, btn, tab);
  if (shots) await page.screenshot({ path: path.join(shots, `dlg-${name}.png`) });
  await check(`dialog ${name}`);
  await closeModal();
}
// a full flow on screen: order typed in the window, saved READY, posted from Approve & Post
await open(2, "+ Type an order");
const modal = page.locator(".gk-modal").last();
await modal.locator("input[list]").first().fill("Softmart Solutions India Pvt Ltd");
await settle();
await check("order calc shown: " + (await modal.locator("span", { hasText: "Total ₹" }).first().innerText().catch(() => "-")));
await closeModal();
await page.locator(".gk-nav").nth(3).click();
await settle();
await page.locator(".gk-table tbody tr").first().click();
await settle();
if (shots) await page.screenshot({ path: path.join(shots, "flow-approve.png") });
await page.getByRole("button", { name: "Post selected to Tally" }).click();
await page.getByRole("button", { name: "Yes" }).click();
await page.waitForSelector(".gk-modal-title:text('Posting result')", { timeout: 60000 });
const posted = await page.locator(".gk-modal-body").last().innerText();
console.log((/1 done/.test(posted) ? "✔" : "✖") + " posted from the window: " + posted.replace(/\s+/g, " ").slice(0, 160));
if (!/1 done/.test(posted)) failed++;
await closeModal();
await page.locator(".gk-nav").nth(4).click();
await settle();
await page.locator(".gk-table tbody tr").first().click();
await page.waitForTimeout(2500);
if (shots) await page.screenshot({ path: path.join(shots, "flow-outbox.png") });
await check("outbox shows the posted bill");

await browser.close();
server.close();
tally.stop();
console.log(failed ? `${failed} problem(s)` : "all screens fine");
process.exit(failed ? 1 : 0);
