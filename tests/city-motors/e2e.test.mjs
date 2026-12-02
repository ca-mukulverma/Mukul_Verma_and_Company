import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { COMPANY, startTally } from "../../city-motors-portal/test/stand-in-tally.js";

// City Motors (docs/CITY_MOTORS.md) end to end: City Motors' Tally PC (the
// Tally connector, as the app's download builds it, beside a stand-in
// TallyPrime) sending to a running app on a TEST database (never production):
//   BASE=http://localhost:3999 DATABASE_URL=<test db> NEXTAUTH_SECRET=<same as the app> \
//   REDIS_URL=<the app's Redis> node --test tests/city-motors/e2e.test.mjs
// It clears City Motors' data, creates its own users, and removes them after.
// SHOTS=<folder> also saves screenshots of the pages.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const { PrismaClient } = require("@prisma/client");
const { encode } = require("next-auth/jwt");
const Redis = require("ioredis");

const BASE = process.env.BASE ?? "http://localhost:3999";
const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL, { tls: { rejectUnauthorized: false }, maxRetriesPerRequest: 2 });
const RUN = Date.now().toString(36).toUpperCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookies = {};

const sessionFor = (user) =>
  encode({ secret: process.env.NEXTAUTH_SECRET, token: { id: user.id, sub: user.id, name: user.name, email: user.email, role: user.role, roleVersion: 1, checkedAt: Date.now() + 3_600_000 } });

async function api(p, { method = "GET", body, as = "admin", key, raw } = {}) {
  const headers = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  else if (as) headers.cookie = `next-auth.session-token=${cookies[as]}`;
  const r = await fetch(`${BASE}/api/city-motors/${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (raw) return r;
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: r.status, json };
}

async function until(check, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await sleep(250);
  }
}

let tally, dir, admin, partner, connector, out = "";
before(async () => {
  await prisma.cityMotorsData.deleteMany({});
  const keys = await redis.keys("citymotors:*");
  if (keys.length) await redis.del(...keys);
  admin = await prisma.user.create({ data: { name: `CM Admin ${RUN}`, email: `cmadmin-${RUN.toLowerCase()}@test.invalid`, role: "ADMIN" } });
  partner = await prisma.user.create({ data: { name: `CM Partner ${RUN}`, email: `cmpartner-${RUN.toLowerCase()}@test.invalid`, role: "PARTNER" } });
  cookies.admin = await sessionFor(admin);
  cookies.partner = await sessionFor(partner);
  tally = await startTally();
  dir = await mkdtemp(path.join(tmpdir(), "cm-e2e-"));
});

after(async () => {
  connector?.kill();
  tally?.close();
  await prisma.user.deleteMany({ where: { id: { in: [admin?.id, partner?.id].filter(Boolean) } } });
  await prisma.cityMotorsData.deleteMany({});
  const keys = await redis.keys("citymotors:*");
  if (keys.length) await redis.del(...keys);
  await prisma.$disconnect();
  redis.disconnect();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("only Admin sees City Motors", async () => {
  assert.equal((await api("status", { as: null })).status, 401);
  assert.equal((await api("overview", { as: "partner" })).status, 403);
  assert.equal((await api("connector/download", { method: "POST", as: "partner" })).status, 403);
  const st = await api("status");
  assert.equal(st.status, 200);
  assert.equal(st.json.tallyPc.connected, false);
  assert.deepEqual(st.json.syncTimes, ["11:30", "13:00", "16:00", "19:00"]);
  assert.deepEqual(
    st.json.branches.map((b) => b.label),
    ["Govindpura", "Gwalior"]
  );
  // Refresh now needs a connected Tally PC
  assert.equal((await api("sync", { method: "POST" })).status, 400);
});

test("the Tally PC's connector sends the salesmen's parties; figures, targets, ledger", async () => {
  // One branch, as the stand-in Tally holds it; office hours all day
  const saved = await api("settings", { method: "POST", body: { companies: [{ label: "Govindpura", name: COMPANY, groups: ["Amar", "Faizal", "Rohit"] }], readFrom: "2026-10-01", hours: { from: "00:00", to: "23:59" } } });
  assert.equal(saved.status, 200);

  // The download: a zip with the connector and this app's address and a new key
  const dl = await api("connector/download", { method: "POST", raw: true });
  assert.equal(dl.status, 200);
  await writeFile(path.join(dir, "c.zip"), Buffer.from(await dl.arrayBuffer()));
  execFileSync("unzip", ["-q", path.join(dir, "c.zip"), "-d", dir]);
  const cdir = path.join(dir, "citymotors-connector");
  const conf = JSON.parse(await readFile(path.join(cdir, "connector.json"), "utf8"));
  assert.equal(conf.api, "/api/city-motors/connector");
  assert.match(conf.key, /^cmk_[0-9a-f]{48}$/);
  assert.equal(conf.url, new URL(BASE).origin); // this app's own address
  conf.tally.port = tally.port;
  await writeFile(path.join(cdir, "connector.json"), JSON.stringify(conf));
  assert.equal((await api("connector/poll", { key: "cmk_wrong" })).status, 401);

  connector = spawn(process.execPath, ["connector.js"], { cwd: cdir, env: { ...process.env, CM_TICK_MS: "300", CM_POLL_MS: "500" }, stdio: "pipe" });
  connector.stdout.on("data", (d) => (out += d));
  connector.stderr.on("data", (d) => (out += d));

  const st = await until(async () => {
    const s = (await api("status")).json;
    return s.branches[0].readAt ? s : null;
  });
  assert.equal(st.branches[0].ok, true);
  assert.deepEqual(st.branches[0].missingGroups, ["Rohit"]);
  assert.ok(st.tallyPc.connected && st.tallyPc.lastSeen);
  // Only Export requests reached Tally, for this company
  assert.ok(tally.asked.every((b) => b.includes("<TALLYREQUEST>Export</TALLYREQUEST>")));

  // Targets for November
  const id = "govindpura:Amar";
  assert.equal((await api("targets", { method: "POST", body: { entries: [{ id, key: "month:2026-11", sales: 20000, recovery: 10000 }, { id: "nobody:X", key: "month:2026-11", sales: 1 }] } })).status, 200);
  const tg = (await api("targets?month=2026-11")).json;
  assert.deepEqual(tg.rows.find((r) => r.id === id).month, { sales: 20000, recovery: 10000 });

  const ov = (await api("overview?from=2026-11-01&to=2026-11-30")).json;
  const amar = ov.rows.find((r) => r.id === id);
  assert.equal(amar.netSales, 10800); // 11,800 billed less a 1,000 credit note
  assert.equal(amar.receipts, 5000);
  assert.equal(amar.salesPct, 54);
  assert.equal(amar.recoveryPct, 50);
  assert.equal(amar.parties, 2);
  assert.equal(ov.rows.find((r) => r.name === "Faizal").receipts, 3000);
  assert.equal(ov.trend.length, 12);

  const sm = (await api(`salesman?id=${encodeURIComponent(id)}&from=2026-11-01&to=2026-11-30`)).json;
  assert.deepEqual(sm.parties.map((p) => p.name).sort(), ["Sehore Motors", "Sharma Auto & Sons"]);
  const party = (await api(`party?salesman=${encodeURIComponent(id)}&name=${encodeURIComponent("Sharma Auto & Sons")}&from=2026-11-01&to=2026-11-30`)).json;
  assert.equal(party.opening, 3200);
  assert.equal(party.closing, 9000);
  assert.deepEqual(
    party.entries.map((e) => [e.d, e.t, e.dr, e.cr, e.bal]),
    [
      ["2026-11-03", "Sales GST", 11800, 0, 15000],
      ["2026-11-10", "Cash Receipt", 0, 5000, 10000],
      ["2026-11-12", "Credit Note", 0, 1000, 9000],
    ]
  );

  if (process.env.SHOTS) await screenshots(id);
});

test("Refresh now reaches the Tally PC within its once-a-minute check (Redis only)", async () => {
  const before = (await api("status")).json.branches[0].readAt;
  const asked = tally.asked.length;
  const r = await api("sync", { method: "POST" });
  assert.equal(r.status, 200);
  assert.match(r.json.message, /within a minute/);
  assert.ok(await redis.get("citymotors:refresh"));
  const st = await until(async () => {
    const s = (await api("status")).json;
    return s.branches[0].readAt !== before ? s : null;
  });
  assert.ok(tally.asked.length > asked);
  assert.equal(await redis.get("citymotors:refresh"), null);
  assert.equal(st.tallyPc.refreshRequested, false);
  assert.match(out, /Refresh now, from the portal/);
  // The quick update kept October (read the first time only) for Sehore Motors
  const sehore = (await api(`party?salesman=govindpura%3AAmar&name=Sehore%20Motors&from=2026-10-01&to=2026-11-30`)).json;
  assert.equal(sehore.entries.length, 1);
});

test("Tally closed: the failure shows, the last figures stay; a new download stops the old key", async () => {
  tally.close();
  await api("sync", { method: "POST" });
  const st = await until(async () => {
    const s = (await api("status")).json;
    return s.branches[0].ok === false ? s : null;
  });
  assert.match(st.branches[0].error, /not reachable/);
  assert.ok(st.branches[0].readAt);
  const oldKey = JSON.parse(await readFile(path.join(dir, "citymotors-connector", "connector.json"), "utf8")).key;
  assert.equal((await api("connector/poll", { key: oldKey })).status, 200);
  await api("connector/download", { method: "POST", raw: true });
  assert.equal((await api("connector/poll", { key: oldKey })).status, 401);
});

// Pages, as Admin sees them (SHOTS=<folder>)
async function screenshots(id) {
  const { chromium } = require("playwright");
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  await context.addCookies([{ name: "next-auth.session-token", value: cookies.admin, url: BASE }]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const shot = async (name, url, ready) => {
    await page.goto(BASE + url);
    await page.locator("h1", { hasText: "City Motors" }).waitFor({ state: "attached", timeout: 120_000 });
    // The welcome tour, then What's new cards: each can come a moment after the last one closed
    for (let i = 0, quiet = 0; i < 30 && quiet < 3; i++) {
      await page.waitForTimeout(700);
      const dialog = page.getByRole("dialog").first();
      if (!(await dialog.isVisible().catch(() => false))) {
        quiet++;
        continue;
      }
      quiet = 0;
      const button = dialog.getByRole("button", { name: /^(Skip|Got it)$/ }).first();
      if (await button.isVisible().catch(() => false)) await button.click();
      else await page.keyboard.press("Escape");
    }
    await page.getByText(ready).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), fullPage: true });
  };
  await shot("cm-salesmen", "/dashboard/city-motors?p=month&d=2026-11-15", "Last 12 months");
  await shot("cm-salesman", `/dashboard/city-motors?view=salesman&id=${encodeURIComponent(id)}&p=month&d=2026-11-15`, "Sehore Motors");
  await shot("cm-party", `/dashboard/city-motors?view=party&s=${encodeURIComponent(id)}&name=${encodeURIComponent("Sharma Auto & Sons")}&p=month&d=2026-11-15`, "Closing balance");
  await shot("cm-targets", "/dashboard/city-motors?view=targets&month=2026-11", "Week targets");
  await shot("cm-settings", "/dashboard/city-motors?view=settings", "Branches and salesmen");
  await browser.close();
  assert.deepEqual(errors, []);
}
