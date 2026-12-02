import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// The GSTR-2B and GSTR-3B pages (public/gst-tools/ + core-1.js and their
// bridges) in Chromium, against a stand-in for /api/gst-tools (same lock
// rules as lib/gst-tools.ts) and a stand-in R2.
// Run: node --test tests/gst-tools/e2e.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const LOCK_MS = 120_000;

// ─── Sample data ─────────────────────────────────────────────────────────────
const GA = "23AABCU9603R1ZX"; // supplier in both
const GB = "27AAACB2894G1ZJ"; // books only
const GC = "24AAACC1206D1ZM"; // 2B: ITC not available
const GD = "09AAACD5678E1Z2"; // 2B: reverse charge
const inv = (inum, dt, txval, igst, cgst, sgst, extra = {}) => ({ inum, dt, val: txval + igst + cgst + sgst, pos: "23", rev: "N", itcavl: "Y", rsn: "", typ: "R", txval, igst, cgst, sgst, cess: 0, ...extra });
const twoBJson = {
  data: {
    gstin: "23AAAAA0000A1Z5",
    rtnprd: "102026",
    docdata: {
      b2b: [
        { ctin: GA, trdnm: "Alpha Traders", supfildt: "11-11-2026", supprd: "102026", inv: [inv("101", "05-10-2026", 10000, 0, 900, 900), inv("102", "12-10-2026", 5000, 0, 450, 450)] },
        { ctin: GC, trdnm: "Car Hire Co", supfildt: "11-11-2026", supprd: "102026", inv: [inv("C-9", "15-10-2026", 2000, 0, 180, 180, { itcavl: "N", rsn: "P" })] },
        { ctin: GD, trdnm: "Delta Legal", supfildt: "11-11-2026", supprd: "102026", inv: [inv("D-1", "20-10-2026", 3000, 540, 0, 0, { rev: "Y", pos: "23" })] },
      ],
    },
  },
};

// ─── Stand-in app + R2 ───────────────────────────────────────────────────────
const db = { r2: new Map(), calls: [], tools: {}, chain: null, sent: [] };
let port;
let seq = 0;
const USERS = { u1: "Ramesh", u2: "Sita" };

function newTool(id, kind, version) {
  db.tools[id] = {
    id, kind, version, state: null, savedAt: null, savedBy: null, lockedBy: null, lockToken: null, lockedAt: 0,
    finalisedAt: null, finalisedBy: null, workingAt: null, summary: null, files: [], final: false, finalSummary: null,
  };
}
const fresh = (t) => t.lockedBy && Date.now() - t.lockedAt < LOCK_MS;
function take(t, user, token) {
  if (!t.lockedBy || !fresh(t) || (t.lockedBy === user && t.lockToken === token)) {
    Object.assign(t, { lockedBy: user, lockToken: token, lockedAt: Date.now() });
    return true;
  }
  return false;
}
const holds = (t, user, token) => t.lockedBy === user && t.lockToken === token && fresh(t);
const url = (key) => `http://localhost:${port}/r2/${key}`;

function view(t, user, token) {
  const mine = !t.final && token ? take(t, user, token) : false;
  const holder = !mine && fresh(t) ? t.lockedBy : null;
  const label = { GSTR1: "GSTR-1", GSTR2B: "GSTR-2B", GSTR3B: "GSTR-3B" }[t.kind];
  return {
    tool: {
      id: t.id, kind: t.kind, label, version: t.version, frequency: "MONTHLY", period: "Oct 2026",
      periodStart: "2026-10-01", periodEnd: "2026-10-31", returnMonth: "2026-10", months: ["2026-10"], final: t.final, training: !!t.training,
      trainingTitle: null, finalisedAt: t.finalisedAt, finalisedBy: t.finalisedBy, itemStatus: t.final ? "filed" : "pending", filedAt: t.final ? "2026-11-20" : null,
    },
    client: { id: "c1", name: "Arohan Motors", gstin: "23AAAAA0000A1Z5" },
    mode: mine ? "edit" : "view",
    canEdit: !t.final,
    why: t.final ? "Filed" : null,
    lockedBy: holder && holder !== user ? { name: USERS[holder], since: new Date(t.lockedAt).toISOString() } : null,
    lockedByMe: !mine && holder === user,
    state: t.state,
    savedAt: t.savedAt,
    savedBy: t.savedBy,
    files: t.final ? [] : t.files.filter((f) => f.uploaded).map((f) => ({ id: f.id, slot: f.slot, name: f.name, size: f.size, url: url(f.key) })),
    working: t.workingAt ? { at: t.workingAt, bytes: 1, url: url("working-" + t.id) } : null,
    summary: t.summary,
    rawPurgedAt: null,
    storageReady: true,
    send: t.training ? null : { clientEmail: true, desk: "Gudakesa Desk", suppliers: [{ gstin: GB, name: "Beta Steel", phone: "9826012345", email: null }] },
  };
}

function post(t, user, body, pathPart) {
  db.calls.push({ tool: t.id, user, action: body.action ?? pathPart });
  if (pathPart === "/send") {
    db.sent.push(body);
    if (body.channel === "whatsapp") return [200, { url: "https://wa.me/919826012345?text=" + encodeURIComponent(body.text) }];
    if (body.channel === "desk") return [200, { desk: "Gudakesa Desk" }];
    return [200, { sentTo: ["owner@example.com"] }];
  }
  assert.match(body.token, /^[A-Za-z0-9_-]{16,40}$/);
  if (body.action === "release") { if (t.lockedBy === user && t.lockToken === body.token) t.lockedBy = null; return [200, { ok: true }]; }
  if (body.action === "lock") return [200, { mine: take(t, user, body.token) }];
  if (!holds(t, user, body.token)) return [409, { error: `${USERS[t.lockedBy] ?? "Someone"} is working on this now.`, lockLost: true }];
  t.lockedAt = Date.now();
  switch (body.action) {
    case "save":
      Object.assign(t, { state: body.state, savedAt: new Date().toISOString(), savedBy: USERS[user] });
      if (body.release) t.lockedBy = null;
      return [200, { savedAt: t.savedAt, savedBy: t.savedBy }];
    case "file": {
      const id = `f${++seq}`;
      t.files.push({ id, slot: body.slot, name: body.name, size: body.size, key: `raw-${id}`, uploaded: false });
      return [200, { id, url: url(`raw-${id}`) }];
    }
    case "file_done": {
      const f = t.files.find((x) => x.id === body.id);
      f.uploaded = true;
      if (["uni"].includes(f.slot)) t.files = t.files.filter((x) => x.slot !== f.slot || x.id === f.id);
      return [200, { ok: true }];
    }
    case "file_remove":
      t.files = t.files.filter((x) => x.id !== body.id);
      return [200, { ok: true }];
    case "working_url":
      return [200, { url: url("working-" + t.id) }];
    case "working":
      Object.assign(t, { workingAt: new Date().toISOString(), summary: body.summary });
      return [200, { workingAt: t.workingAt }];
    case "finalise":
      Object.assign(t, { finalisedAt: new Date().toISOString(), finalisedBy: USERS[user], summary: body.summary, track: body.track, reclaimed: body.reclaimed });
      return [200, { finalisedAt: t.finalisedAt, finalisedBy: t.finalisedBy, record: body.track ? { added: { toEnter: body.track.toEnter.length, notIn2B: body.track.notIn2B.length, deferred: body.track.deferred.length }, closed: { entered: 0, reported: 0 } } : null }];
    case "unfinalise":
      Object.assign(t, { finalisedAt: null, finalisedBy: null });
      return [200, { ok: true }];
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
    const u = new URL(req.url, "http://x");
    const send = (status, data, type = "application/json", extra = {}) => {
      res.writeHead(status, { "Content-Type": type, ...extra });
      res.end(type === "application/json" ? JSON.stringify(data) : data);
    };
    if (u.pathname.startsWith("/gst-tools/") || u.pathname.startsWith("/gstr1-workbench/")) {
      return send(200, await readFile(path.join(root, "public", u.pathname)), u.pathname.endsWith(".js") ? "application/javascript" : "text/html");
    }
    if (u.pathname.startsWith("/r2/")) {
      const key = u.pathname.slice(4);
      if (req.method === "OPTIONS") return send(204, "", "text/plain", cors);
      if (req.method === "PUT") { db.r2.set(key, { body, gzip: req.headers["content-encoding"] === "gzip" }); return send(200, "", "text/plain", cors); }
      const obj = db.r2.get(key);
      if (!obj) return send(404, "", "text/plain", cors);
      return send(200, obj.body, "application/octet-stream", { ...cors, ...(obj.gzip && { "Content-Encoding": "gzip" }) });
    }
    const m = /^\/api\/gst-tools\/([\w-]+)(\/chain|\/send)?$/.exec(u.pathname);
    if (m && db.tools[m[1]]) {
      const t = db.tools[m[1]];
      if (m[2] === "/chain") return send(200, db.chain);
      if (req.method === "GET") return send(200, view(t, userOf(req), u.searchParams.get("token")));
      const [status, data] = post(t, userOf(req), JSON.parse(body.toString() || "{}"), m[2]);
      return send(status, data);
    }
    send(404, { error: "not found" });
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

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

async function open(page_, toolId, user = "u1") {
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addCookies([{ name: "user", value: user, url: `http://localhost:${port}` }]);
  await context.addInitScript(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`[${user}] pageerror:`, e.message));
  await page.goto(`http://localhost:${port}/gst-tools/${page_}?tool=${toolId}`);
  await page.waitForFunction(() => {
    const s = document.querySelector("[data-st]")?.textContent || "";
    return s && !/Opening|Dobara|Saved files|Pichhle steps se bhar/.test(s);
  }, null, { timeout: 60_000 });
  return { page, context };
}
async function until(test, ms = 15_000) {
  for (let t = 0; t < ms; t += 50) {
    if (test()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail("timed out waiting for the page");
}

// A Tally purchase register
async function purchaseRegister(page) {
  return page.evaluate(([GA, GB]) => {
    const rows = [["Arohan Motors"], ["Purchase Register"], ["Date", "Particulars", "Voucher Type", "Voucher No.", "Supplier Invoice No.", "Supplier Invoice Date", "GSTIN/UIN", "Gross Total", "Purchase @18%", "CGST", "SGST", "IGST"]];
    rows.push([new Date(2026, 9, 5), "Alpha Traders", "Purchase", "P/1", "101", new Date(2026, 9, 5), GA, 11800, 10000, 900, 900, 0]);
    rows.push([new Date(2026, 9, 8), "Beta Steel", "Purchase", "P/2", "301", new Date(2026, 9, 8), GB, 23600, 20000, 1800, 1800, 0]);
    rows.push([new Date(2026, 9, 9), "Local Transporter", "Purchase", "P/3", "U-1", new Date(2026, 9, 9), "", 1050, 1000, 25, 25, 0]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), "Purchase");
    return Array.from(new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" })));
  }, [GA, GB]);
}

// ─── GSTR-2B ─────────────────────────────────────────────────────────────────
test("2B: JSON from the portal, prima facie choices, lists, sending, finalise", async () => {
  newTool("t2b", "GSTR2B", "gstr2b-v1");
  const { page, context } = await open("gstr2b-v1.html", "t2b");
  assert.equal(await page.inputValue("#pName"), "Arohan Motors");
  assert.equal(await page.inputValue("#pPeriod"), "2026-10");

  await page.setInputFiles('input[data-slot="books"]', { name: "Purchase Oct.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from(await purchaseRegister(page)) });
  await page.setInputFiles('input[data-slot="tbB"]', { name: "returns_R2B_102026.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(twoBJson)) });
  await until(() => db.tools.t2b.files.filter((f) => f.uploaded).length === 2);
  await page.click("#btnRecon");
  await page.waitForSelector("#wbDecide:not([hidden])");

  // Prima facie: 102 is in 2B but not in the books → defer; 101 matched → take; unregistered U-1 with tax → RCM
  const choice = (no) => page.evaluate((no) => {
    for (const tr of document.querySelectorAll("#wbDecide tbody tr")) if (tr.children[1].textContent.startsWith(no)) {
      const s = tr.querySelector("select"), c = tr.querySelector("input[type=checkbox]");
      return { itc: s ? s.value : tr.children[4].textContent, rcm: c ? c.checked : tr.children[5].textContent };
    }
    return null;
  }, no);
  await page.click('#wbDecide [data-fk="all"]');
  assert.equal((await choice("102")).itc, "defer");
  assert.equal((await choice("101")).itc, "take");
  assert.match((await choice("C-9")).itc, /not available/);
  assert.match(String((await choice("D-1")).rcm), /RCM/);
  assert.equal((await choice("U-1")).rcm, true);

  // Staff mark 101 ineligible
  await page.evaluate(() => {
    for (const tr of document.querySelectorAll("#wbDecide tbody tr")) if (tr.children[1].textContent.startsWith("101")) {
      const s = tr.querySelector("select"); s.value = "inel"; s.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await until(() => db.tools.t2b.state?.dec && Object.keys(db.tools.t2b.state.dec).length === 1);

  // Lists: 102 to enter; 301 not in 2B; send to the client by email and Desk, and to the supplier on WhatsApp
  const lists = await page.textContent("#wbLists");
  assert.match(lists, /Tally me entry karni hai · 3 bills/);
  assert.match(lists, /supplier ne GSTR-1 me nahi dikhaya · 1 bills/);
  await page.click('[data-send="TO_ENTER|email|client"]');
  await until(() => db.sent.length === 1);
  assert.equal(db.sent[0].list, "TO_ENTER");
  assert.ok(db.sent[0].file.base64.length > 100, "the Excel is attached");
  assert.match(db.sent[0].text, /102/);
  await page.click('[data-send="NOT_IN_2B|desk|client"]');
  await until(() => db.sent.length === 2);
  assert.equal(db.sent[1].channel, "desk");
  assert.equal(await page.inputValue('[data-ph="0"]'), "9826012345", "the saved supplier number is filled in");
  await page.click('[data-sup="0|whatsapp"]');
  await until(() => db.sent.length === 3);
  assert.equal(db.sent[2].to, "supplier");
  assert.equal(db.sent[2].gstin, GB);
  await page.waitForFunction(() => window.__opened.length === 1);
  assert.match(await page.evaluate(() => window.__opened[0]), /^https:\/\/wa\.me\//);

  // Finalise → summary for the 3B, and the bills record
  await page.click("#wbFinal [data-finalise]");
  await until(() => db.tools.t2b.finalisedAt);
  const t = db.tools.t2b;
  assert.equal(t.summary.itc.inel.C, 900);
  assert.equal(t.summary.itc.defer.C, 450);
  assert.equal(t.summary.rcmBooks.C, 25);
  assert.equal(t.summary.n.rcm, 1);
  assert.deepEqual(t.track.toEnter.map((b) => b.no).sort(), ["102", "C-9", "D-1"]);
  // 2B bills not in the books are deferred until entered (D-1 too: reverse charge, not in books)
  assert.deepEqual(t.track.deferred.map((b) => b.no).sort(), ["102", "D-1"]);
  assert.ok(t.track.notIn2B.some((b) => b.no === "301"));
  assert.ok(t.track.booksKeys.includes(`${GA}|Invoice|101`));
  assert.ok(t.track.twoBKeys.includes(`${GA}|Invoice|102`));
  assert.ok(db.r2.get("working-t2b").gzip);
  const w = JSON.parse(gunzipSync(db.r2.get("working-t2b").body).toString());
  assert.ok(w.R.rows.length >= 5);
  await page.waitForFunction(() => /Finalised/.test(document.querySelector("#wbFinal").textContent));
  assert.equal(await page.isDisabled("#btnRecon"), true, "finalised work is locked until un-finalised");
  await page.goto("about:blank");
  await until(() => db.tools.t2b.lockedBy === null);

  // Reopening restores the files, the reconciliation and the staff's choice
  const again = await open("gstr2b-v1.html", "t2b");
  await again.page.waitForSelector("#wbDecide:not([hidden])");
  await again.page.click('#wbDecide [data-fk="changed"]');
  assert.match(await again.page.textContent("#wbDecide tbody"), /101/);
  assert.match(await again.page.textContent("#wbFinal"), /Finalised by Ramesh/);
  await again.context.close();
  await context.close();
});

// ─── GSTR-3B ─────────────────────────────────────────────────────────────────
test("3B: fills itself from GSTR-1 and the finalised 2B, needs comments, finalises", async () => {
  // The saved GSTR-1 working (compact) and the 2B file, as the chain gives them
  const lines = [
    { gstin: "23AABCU9603R1ZX", party: "Buyer One", vno: "S/1", date: 46300, pos: 23, type: "Sales", rate: 18, taxable: 100000, hsn: "8708", qty: 1, uqc: null, branch: null, ex: null, gross: 118000 },
    { gstin: null, party: "Cash", vno: "S/2", date: 46301, pos: 23, type: "Sales", rate: 18, taxable: 20000, hsn: "8708", qty: 1, uqc: null, branch: null, ex: null, gross: 23600 },
  ];
  db.r2.set("g1", { body: Buffer.from(JSON.stringify({ v: 1, lines, einvRows: [], ecdnrRows: [], issues: [], home: 23, party: "Arohan Motors", period: "For the Month of Oct 2026" })), gzip: false });
  db.r2.set("raw-2bjson", { body: Buffer.from(JSON.stringify(twoBJson)), gzip: false });
  const twoBSummary = db.tools.t2b.summary;
  db.chain = {
    gstr1: [{ period: "Oct 2026", version: "v6", url: url("g1"), summary: null, status: "filed" }],
    gstr1a: null,
    twoB: [{ month: "2026-10", id: "t2b", finalised: true, summary: twoBSummary, files: [{ id: "x", name: "returns_R2B_102026.json", url: url("raw-2bjson") }] }],
    deferred: [{ id: "d1", month: "2026-08", gstin: GA, supplier: "Alpha Traders", docNo: "88", I: 0, C: 100, S: 100, X: 0 }],
    previous: { period: "Sep 2026", closing: { credit: { I: 1000, C: 500, S: 500, X: 0 }, cash: { I: 0, C: 0, S: 0, X: 0 } } },
  };
  newTool("t3b", "GSTR3B", "gstr3b-v2");
  const { page, context } = await open("gstr3b-v2.html", "t3b");
  await page.waitForFunction(() => window.W3.A.res, null, { timeout: 60_000 });
  // The universal working (rebuilt) and the 2B file were saved with this 3B
  await until(() => db.tools.t3b.files.filter((f) => f.uploaded).map((f) => f.slot).sort().join() === "tbA,uni");
  assert.equal(await page.inputValue("#in_rev1_C"), "900", "ineligible from 2B → 4B(1)");
  assert.equal(await page.inputValue("#in_rev2_C"), "450", "deferred from 2B → 4B(2)");
  assert.equal(await page.inputValue("#in_otherRcm_C"), "25", "RCM from the books → other RCM");
  assert.equal(await page.inputValue("#in_opening_I"), "1000", "previous 3B's closing → opening");
  const res = await page.evaluate(() => ({ taxable: window.W3.A.res.liab.taxableNet, net: window.W3.A.res.liab.net }));
  assert.equal(res.taxable, 120000);
  assert.equal(res.net.C, 10800);

  // A GSTR-1A change without a comment blocks finalising
  await page.fill("#in_liab1a_C", "90");
  await page.fill("#in_liab1a_S", "90");
  await page.dispatchEvent("#in_liab1a_S", "change");
  await page.waitForFunction(() => window.W3.A.res && window.W3.A.res.liab.net.C === 10890);
  assert.equal(await page.isDisabled("#wbFinal3b [data-fin]"), true);
  await page.fill('[data-ck="liab1a"]', "GSTR-1A: invoice S/9 missed in GSTR-1");
  await page.waitForFunction(() => !document.querySelector("#wbFinal3b [data-fin]").disabled);

  // Reclaim the deferred bill
  await page.check('[data-rc="d1"]');
  assert.equal(await page.inputValue("#in_reclaim_C"), "100");

  await page.click("#wbFinal3b [data-fin]");
  await until(() => db.tools.t3b.finalisedAt);
  const s = db.tools.t3b.summary;
  assert.equal(s.figures.taxable, 120000);
  assert.equal(s.liability.net.C, 10890);
  assert.ok(s.adjustments.some((a) => a.key === "liab1a" && /S\/9/.test(a.comment)));
  assert.ok(s.adjustments.every((a) => a.comment), "every figure has a comment");
  assert.deepEqual(db.tools.t3b.reclaimed, ["d1"]);
  assert.ok(s.closing.credit);
  await page.goto("about:blank");
  await until(() => db.tools.t3b.lockedBy === null);

  // Reopening restores the files, figures, comments and the result, without filling again
  const uploads = db.calls.filter((c) => c.tool === "t3b" && c.action === "file").length;
  const again = await open("gstr3b-v2.html", "t3b");
  await again.page.waitForFunction(() => window.W3.A.res, null, { timeout: 60_000 });
  assert.equal(await again.page.inputValue('[data-ck="liab1a"]'), "GSTR-1A: invoice S/9 missed in GSTR-1");
  assert.equal(await again.page.inputValue("#in_liab1a_C"), "90");
  assert.ok(await again.page.isChecked('[data-rc="d1"]'));
  assert.match(await again.page.textContent("#wbFinal3b"), /Finalised by Ramesh/);
  assert.equal(await again.page.isDisabled("#in_rev1_C"), true, "finalised: locked until un-finalised");
  assert.equal(db.calls.filter((c) => c.tool === "t3b" && c.action === "file").length, uploads);
  await again.context.close();
  await context.close();
});

test("3B: a filed return shows its finalised summary", async () => {
  db.tools.t3b.final = true;
  db.tools.t3b.lockedBy = null;
  const { page, context } = await open("gstr3b-v2.html", "t3b");
  assert.equal(await page.isVisible("#flowA"), false);
  assert.match(await page.textContent(".main"), /finalised working/);
  assert.match(await page.textContent(".main"), /S\/9 missed/);
  await context.close();
});

// ─── Training: the GSTR-1 page saves through /api/gst-tools ─────────────────
test("training: GSTR-1 opens as a training tool and saves its working there", async () => {
  newTool("tg1", "GSTR1", "v6");
  db.tools.tg1.training = true;
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addCookies([{ name: "user", value: "u1", url: `http://localhost:${port}` }]);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  await page.goto(`http://localhost:${port}/gstr1-workbench/v6.html?tool=tg1`);
  await page.waitForFunction(() => /Nothing saved yet|Saved/.test(document.querySelector("[data-st]")?.textContent || ""));
  assert.match(await page.textContent(".wb-bar"), /Training/);
  assert.equal(await page.inputValue("#aParty"), "Arohan Motors");
  await page.click("#einvNo");
  const bytes = await page.evaluate(() => {
    const rows = [["Sales Register"], ["Date", "Particulars", "Voucher Type", "Voucher No.", "GSTIN/UIN", "Gross Total", "Sales @18%", "CGST", "SGST", "IGST"]];
    for (let i = 1; i <= 5; i++) rows.push([new Date(2026, 9, i), "Party " + i, "Sales", "INV/" + i, "", 1180 * i, 1000 * i, 90 * i, 90 * i, 0]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), "Sales");
    return Array.from(new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" })));
  });
  await page.setInputFiles('input[data-slot="sales"]', { name: "Sales.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from(bytes) });
  await until(() => db.tools.tg1.files.some((f) => f.uploaded));
  await page.click("#btnProcess");
  await until(() => db.tools.tg1.workingAt);
  assert.equal(db.tools.tg1.summary.table31.net.taxable, 15000);
  const w = JSON.parse(gunzipSync(db.r2.get("working-tg1").body).toString());
  assert.equal(w.lines.length, 5);
  await context.close();
});
