import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// The GSTR-1 Workbench page (public/gstr1-workbench/v6.html + bridge-1.js) in
// Chromium, against a stand-in for the app's API (with the same lock rules as
// lib/gstr1-workbench.ts) and a stand-in R2.
// Run: node --test tests/gstr1-workbench/

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ITEM = "item-1";
const LOCK_MS = 120_000;
const USERS = { u1: "Ramesh", u2: "Sita" };

// ─── Stand-in app + R2 ───────────────────────────────────────────────────────
const db = {
  item: { status: "pending", filedAt: null },
  wb: null, // { state, savedAt, savedBy, lockedBy, lockedAt, working, summary, files: [] }
  r2: new Map(), // key -> { body, gzip }
  calls: [],
};
let port;
let seq = 0;

const fresh = (wb) => wb.lockedBy && Date.now() - wb.lockedAt < LOCK_MS;
// The lock is one person's one tab (user + the tab's token)
function take(wb, user, token) {
  if (!wb.lockedBy || !fresh(wb) || (wb.lockedBy === user && wb.lockToken === token)) {
    wb.lockedBy = user;
    wb.lockToken = token;
    wb.lockedAt = Date.now();
    return true;
  }
  return false;
}
const holds = (wb, user, token) => wb.lockedBy === user && wb.lockToken === token && fresh(wb);
const final = () => db.item.status !== "pending" || !!db.item.filedAt;

function view(user, token) {
  if (!db.wb && !final()) db.wb = { state: null, savedAt: null, savedBy: null, lockedBy: null, lockedAt: 0, working: null, summary: null, files: [] };
  const wb = db.wb;
  const mine = wb && !final() && token ? take(wb, user, token) : false;
  const holder = wb && !mine && fresh(wb) ? wb.lockedBy : null;
  return {
    item: { id: ITEM, workType: "GSTR-1", frequency: "MONTHLY", period: "Oct 2026", periodStart: "2026-10-01", returnMonth: "2026-10", status: db.item.status, filedAt: db.item.filedAt, final: final() },
    client: { id: "c1", name: "Arohan Motors", gstin: "23AABCU9603R1ZX" },
    version: "v6",
    mode: mine ? "edit" : "view",
    canEdit: !final(),
    lockedBy: holder && holder !== user ? { name: USERS[holder], since: new Date(wb.lockedAt).toISOString() } : null,
    lockedByMe: !mine && holder === user,
    state: wb?.state ?? null,
    savedAt: wb?.savedAt ?? null,
    savedBy: wb?.savedBy ?? null,
    files: final() ? [] : (wb?.files ?? []).filter((f) => f.uploaded).map((f) => ({ id: f.id, slot: f.slot, name: f.name, size: f.size, url: `http://localhost:${port}/r2/${f.key}` })),
    working: wb?.working ? { at: wb.working, bytes: 1, url: `http://localhost:${port}/r2/working` } : null,
    summary: wb?.summary ?? null,
    rawPurgedAt: null,
    storageReady: true,
  };
}

function post(user, body) {
  const wb = db.wb;
  db.calls.push({ user, action: body.action });
  assert.match(body.token, /^[A-Za-z0-9_-]{16,40}$/, "every change carries the tab token");
  if (body.action === "release") {
    if (wb.lockedBy === user && wb.lockToken === body.token) wb.lockedBy = null;
    return [200, { ok: true }];
  }
  if (body.action === "lock") {
    const mine = take(wb, user, body.token);
    return [200, { mine, lockedBy: mine ? null : { name: USERS[wb.lockedBy], since: new Date(wb.lockedAt).toISOString() } }];
  }
  if (!holds(wb, user, body.token)) return [409, { error: `${USERS[wb.lockedBy] ?? "Someone"} is working on this now.`, lockLost: true }];
  wb.lockedAt = Date.now();
  switch (body.action) {
    case "save":
      wb.state = body.state;
      wb.savedAt = new Date().toISOString();
      wb.savedBy = USERS[user];
      if (body.release) wb.lockedBy = null;
      return [200, { savedAt: wb.savedAt, savedBy: wb.savedBy }];
    case "file": {
      const id = `f${++seq}`;
      wb.files.push({ id, slot: body.slot, name: body.name, size: body.size, key: `raw-${id}`, uploaded: false });
      return [200, { id, url: `http://localhost:${port}/r2/raw-${id}` }];
    }
    case "file_done": {
      const f = wb.files.find((x) => x.id === body.id);
      f.uploaded = true;
      if (["uni", "utilA", "utilB"].includes(f.slot)) wb.files = wb.files.filter((x) => x.slot !== f.slot || x.id === f.id);
      return [200, { ok: true }];
    }
    case "file_remove":
      wb.files = wb.files.filter((x) => x.id !== body.id);
      return [200, { ok: true }];
    case "working_url":
      return [200, { url: `http://localhost:${port}/r2/working` }];
    case "working":
      wb.working = new Date().toISOString();
      wb.summary = body.summary;
      return [200, { workingAt: wb.working }];
  }
  return [400, { error: "?" }];
}

const userOf = (req) => /(?:^|;\s*)user=(\w+)/.exec(req.headers.cookie || "")?.[1] ?? "u1";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, PUT", "Access-Control-Allow-Headers": "Content-Type, Content-Encoding" };

function startServer() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, "http://x");
    const send = (status, data, type = "application/json", extra = {}) => {
      res.writeHead(status, { "Content-Type": type, ...extra });
      res.end(type === "application/json" ? JSON.stringify(data) : data);
    };
    if (url.pathname.startsWith("/gstr1-workbench/")) {
      const file = path.join(root, "public", url.pathname);
      return send(200, await readFile(file), url.pathname.endsWith(".js") ? "application/javascript" : "text/html");
    }
    if (url.pathname.startsWith("/r2/")) {
      const key = url.pathname.slice(4);
      if (req.method === "OPTIONS") return send(204, "", "text/plain", cors);
      if (req.method === "PUT") {
        db.r2.set(key, { body, gzip: req.headers["content-encoding"] === "gzip" });
        return send(200, "", "text/plain", cors);
      }
      const obj = db.r2.get(key);
      if (!obj) return send(404, "", "text/plain", cors);
      return send(200, obj.body, "application/octet-stream", { ...cors, ...(obj.gzip && { "Content-Encoding": "gzip" }) });
    }
    if (url.pathname === `/api/compliance/gstr1-workbench/${ITEM}`) {
      const user = userOf(req);
      if (req.method === "GET") return send(200, view(user, url.searchParams.get("token")));
      const [status, data] = post(user, JSON.parse(body.toString() || "{}"));
      return send(status, data);
    }
    send(404, { error: "not found" });
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

// ─── Browser ─────────────────────────────────────────────────────────────────
let server, browser;
before(async () => {
  server = await startServer();
  port = server.address().port;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function open(user) {
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addCookies([{ name: "user", value: user, url: `http://localhost:${port}` }]);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`[${user}] pageerror:`, e.message));
  await page.goto(`http://localhost:${port}/gstr1-workbench/v6.html?item=${ITEM}`);
  await page.waitForFunction(() => {
    const s = document.querySelector("[data-st]")?.textContent || "";
    return s && !/Opening|Processing|saved files/.test(s);
  });
  return { page, context };
}

// A Tally columnar sales register
async function register(page) {
  return page.evaluate(() => {
    const rows = [["Arohan Motors"], ["Sales Register"], ["Date", "Particulars", "Voucher Type", "Voucher No.", "GSTIN/UIN", "Gross Total", "Sales @18%", "CGST", "SGST", "IGST"]];
    for (let i = 1; i <= 12; i++) {
      const tv = 1000 * i;
      rows.push([new Date(2026, 9, i), "Party " + i, "Sales", "INV/" + i, i % 2 ? "23AABCU9603R1ZX" : "", tv * 1.18, tv, tv * 0.09, tv * 0.09, 0]);
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), "Sales");
    return Array.from(new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" })));
  });
}

const sheetRows = (page, bytes, sheet) =>
  page.evaluate(([b, s]) => XLSX.utils.sheet_to_json(XLSX.read(new Uint8Array(b)).Sheets[s], { header: 1 }), [bytes, sheet]);

let firstWorking;

// Waits for something the page saves in the background
async function until(test, ms = 10_000) {
  for (let t = 0; t < ms; t += 50) {
    if (test()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail("timed out waiting for the page to save");
}

// The "Use as" choice of the register's Gross Total column
const grossRole = (page) =>
  page.locator("#regMaps tbody tr").filter({ has: page.locator("td:first-child", { hasText: /^Gross Total/ }) }).locator('select[data-k="role"]');

test("a new period opens prefilled; uploads, mapping and the processed working are saved", async () => {
  const { page, context } = await open("u1");
  assert.equal(await page.inputValue("#aParty"), "Arohan Motors");
  assert.equal(await page.inputValue("#aGstin"), "23AABCU9603R1ZX");
  assert.equal(await page.inputValue("#aPeriod"), "2026-10");
  assert.ok(await page.isVisible("[data-save]"));

  await page.click("#einvNo");
  const bytes = Buffer.from(await register(page));
  await page.setInputFiles('input[data-slot="sales"]', { name: "Sales Oct.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: bytes });
  await page.waitForFunction(() => document.querySelector("[data-st]").textContent.startsWith("Saved"));
  assert.equal(db.wb.files.filter((f) => f.uploaded).length, 1);
  assert.deepEqual(db.r2.get("raw-f1").body, bytes);

  // Change a column's use: the register's Gross Total is ignored
  const gross = grossRole(page);
  await gross.selectOption("ignore");
  await page.click("[data-save]");
  await page.waitForFunction(() => document.querySelector("[data-st]").textContent.startsWith("Saved"));
  const map = db.wb.state.files[0].map;
  assert.equal(db.wb.state.a.einv, false);
  assert.ok(map.cols.some(([index, role]) => index === 5 && role === "ignore"));

  await page.click("#btnProcess");
  await page.waitForFunction(() => /working saved/.test(document.querySelector("[data-st]").textContent));
  const stored = db.r2.get("working");
  assert.ok(stored.gzip, "the compact working is gzipped");
  const compact = JSON.parse(gunzipSync(stored.body).toString());
  assert.equal(compact.lines.length, 12);
  assert.equal(compact.version, "v6");
  assert.equal(db.wb.summary.table31.net.taxable, 78000);
  assert.equal(db.wb.summary.lines, 12);
  await until(() => db.wb.state.a.processed === true);

  const dl = page.waitForEvent("download");
  await page.click("#btnDlUni");
  firstWorking = await readFile(await (await dl).path());
  // Leaving the page lets the lock go (a beacon on pagehide)
  await page.goto("about:blank");
  await until(() => db.wb.lockedBy === null);
  await context.close();
});

test("reopening restores the files, the mapping and the processed result without uploading again", async () => {
  const uploadsBefore = db.calls.filter((c) => c.action === "file").length;
  const { page, context } = await open("u1");
  assert.match(await page.textContent("[data-st]"), /Saved .* by Ramesh/);
  assert.equal(await page.locator(".flist li").first().textContent().then((t) => t.includes("Sales Oct.xlsx")), true);
  const gross = grossRole(page);
  assert.equal(await gross.inputValue(), "ignore");
  assert.equal(await page.evaluate(() => !!window.WB.A.result), true);
  assert.ok(await page.isVisible("#stepResultA"));
  assert.equal(db.calls.filter((c) => c.action === "file").length, uploadsBefore);

  // A second person sees it read-only, with who is working on it
  const other = await open("u2");
  const noteText = await other.page.textContent("[data-note]");
  assert.match(noteText, /Ramesh is working on this since/);
  assert.equal(await other.page.isDisabled("#btnProcess"), true);
  assert.equal(await other.page.isDisabled("#aParty"), true);
  assert.equal(await other.page.isVisible("[data-save]"), false);
  // …but can still download
  const dl = other.page.waitForEvent("download");
  await other.page.click("#btnDlUni");
  assert.ok((await readFile(await (await dl).path())).length > 1000);
  assert.equal(db.calls.filter((c) => c.user === "u2" && c.action !== "lock").length, 0, "the viewer saves nothing");

  // Removing a file deletes it from the app
  page.on("dialog", (d) => d.accept());
  await page.click(".flist li button");
  await until(() => db.wb.files.length === 0 && db.wb.state.files.length === 0);
  await other.context.close();
  await context.close();
});

test("the same person's second tab only views; a reload of the first tab keeps editing", async () => {
  // The earlier test's tabs were closed without a beacon: their lock has lapsed
  db.wb.lockedBy = null;
  const { page, context } = await open("u1");
  assert.ok(await page.isVisible("[data-save]"));
  const second = await context.newPage();
  await second.goto(`http://localhost:${port}/gstr1-workbench/v6.html?item=${ITEM}`);
  await second.waitForFunction(() => /view only/.test(document.querySelector("[data-st]")?.textContent || ""));
  assert.match(await second.textContent("[data-note]"), /open in another tab/);
  assert.equal(await second.isDisabled("#aParty"), true);
  await second.close();
  await page.reload();
  await page.waitForFunction(() => /^Saved|Nothing saved/.test(document.querySelector("[data-st]")?.textContent || ""));
  assert.ok(await page.isVisible("[data-save]"), "the reloaded tab edits again");
  await context.close();
});

test("someone else taking over stops this page saving", async () => {
  // The earlier test's tabs were closed without a beacon: their lock has lapsed
  db.wb.lockedBy = null;
  const { page, context } = await open("u1");
  // u1's lock lapses and u2 takes it
  db.wb.lockedAt = Date.now() - LOCK_MS - 1000;
  const other = await open("u2");
  assert.ok(await other.page.isVisible("[data-save]"));
  await page.fill("#aParty", "Changed by Ramesh");
  await page.click("[data-save]");
  await page.waitForFunction(() => /View only/.test(document.querySelector("[data-st]").textContent));
  assert.match(await page.textContent("[data-note]"), /Sita is working on this now/);
  assert.equal(await page.isDisabled("#aParty"), true);
  await other.context.close();
  await context.close();
});

test("a filed GSTR-1 shows its final working from the compact data and rebuilds the same Universal Working", async () => {
  db.item = { status: "filed", filedAt: "2026-11-11" };
  const { page, context } = await open("u1");
  assert.match(await page.textContent("[data-note]"), /filed on 11 Nov/);
  assert.ok(await page.isVisible("#stepResultB"));
  assert.ok(await page.isVisible("#stepUtilB"));
  assert.equal(await page.isVisible("#stepUniB"), false);
  assert.equal(await page.isVisible(".modes"), false);
  assert.equal(await page.isVisible("[data-save]"), false);

  const dl = page.waitForEvent("download");
  await page.click("[data-final]");
  const rebuilt = await readFile(await (await dl).path());
  for (const sheet of ["GSTR 1  sales", "B2B_sales", "B2C_S&C", "HSN B2B", "Errors & Warnings"]) {
    assert.deepEqual(await sheetRows(page, [...rebuilt], sheet), await sheetRows(page, [...firstWorking], sheet), sheet);
  }

  // The GST utility can still be made
  const util = page.waitForEvent("download");
  await page.click("#btnUtilB");
  assert.match((await util).suggestedFilename(), /^GSTR1_Utility_Arohan_Motors/);
  await context.close();
});
