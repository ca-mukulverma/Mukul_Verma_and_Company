// The portal's API, as a Web-standard handler: (Request) => Response.
// Used online (api/index.js on Vercel) and on a PC (server.js).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { get, set, getMany, store } from "./store.js";
import { demoSnapshot, demoTargets } from "./demo.js";
import { zip } from "./zip.js";
import { hasRedis, rget, rset, rdel } from "./redis.js";
import * as R from "./report.js";

export const DEFAULT_SETTINGS = {
  // "demo": made-up figures to show the portal; "tally": what the Tally PC sends
  source: "demo",
  companies: [
    { id: "govindpura", label: "Govindpura", name: "City Motors Govindpura 2023", groups: ["Amar", "Faizal", "Rohit", "Ziyab"] },
    { id: "gwalior", label: "Gwalior", name: "City Motors Gwalior", groups: ["AMIT", "JITENDRA", "MANOJ", "ROHIT"] },
  ],
  readFrom: "2025-04-01", // vouchers are read from this day
  syncTimes: ["11:30", "13:00", "16:00", "19:00"], // the Tally PC sends an update at these times (IST)
  hours: { from: "09:30", to: "20:30" }, // office hours (IST): "Refresh now" works in them
  salesBasis: "gross", // "gross": bill value with GST; "taxable": value before GST
};

const ONLINE = store.kind === "postgres";
const PASSWORD = process.env.OWNER_PASSWORD || "";
const SECRET = process.env.SESSION_SECRET || crypto.createHash("sha256").update(`cm|${PASSWORD}|${process.env.DATABASE_URL || process.env.POSTGRES_URL || "local"}`).digest("hex");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const sessionToken = () => crypto.createHmac("sha256", SECRET).update(`owner|${PASSWORD}`).digest("hex");
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ─── Loading ────────────────────────────────────────────────────────────────

async function getSettings() {
  const saved = (await get("settings", {})) ?? {};
  return { ...DEFAULT_SETTINGS, ...saved, hours: { ...DEFAULT_SETTINGS.hours, ...(saved.hours ?? {}) } };
}

async function load() {
  const settings = await getSettings();
  const src = settings.source;
  const snapKeys = settings.companies.map((c) => `snap:${src}:${c.id}`);
  const got = await getMany([`targets:${src}`, "status", "connector", ...snapKeys]);
  const snapshots = {};
  settings.companies.forEach((c, i) => (snapshots[c.id] = got[snapKeys[i]] ?? null));
  let targets = got[`targets:${src}`] ?? {};
  if (src === "demo") {
    // made-up figures, made on first use
    const period = { from: settings.readFrom, to: R.todayIso() };
    for (const c of settings.companies) {
      if (!snapshots[c.id] || snapshots[c.id].to < period.to) {
        snapshots[c.id] = demoSnapshot(c, period);
        await set(`snap:demo:${c.id}`, snapshots[c.id]);
      }
    }
    if (!Object.keys(targets).length) {
      targets = demoTargets(settings.companies, snapshots);
      await set("targets:demo", targets);
    }
  }
  const seen = hasRedis ? await rget("cm:seen").catch(() => null) : null;
  return { settings, snapshots, targets, status: got.status ?? {}, connector: got.connector ?? {}, seen };
}

function branchStatus(c) {
  return c.settings.companies.map((co) => {
    const st = c.settings.source === "tally" ? c.status[co.id] ?? {} : { ok: true };
    const snap = c.snapshots[co.id];
    return {
      id: co.id,
      label: co.label,
      name: co.name,
      readAt: snap?.readAt ?? null,
      ok: snap || st.ok === false ? st.ok ?? true : null,
      error: st.ok === false ? st.error : null,
      failedAt: st.failedAt ?? null,
      missingGroups: snap?.missingGroups ?? [],
    };
  });
}

function statusOf(c) {
  const k = { ...c.connector };
  if (c.seen && (!k.lastSeen || c.seen > k.lastSeen)) k.lastSeen = c.seen;
  return {
    source: c.settings.source,
    salesBasis: c.settings.salesBasis,
    today: R.todayIso(),
    branches: branchStatus(c),
    syncTimes: c.settings.syncTimes,
    checkEvery: pollEvery(),
    quickChecks: hasRedis,
    hours: c.settings.hours,
    online: ONLINE,
    passwordSet: Boolean(PASSWORD),
    tallyPc: { connected: Boolean(k.keyHash), lastSeen: k.lastSeen ?? null, version: k.version ?? null, refreshRequested: Boolean(k.refreshRequested), refreshAskedAt: k.refreshAskedAt ?? null },
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });

const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
function period(q) {
  const today = R.todayIso();
  const from = isDay(q.get("from")) ? q.get("from") : `${today.slice(0, 7)}-01`;
  const to = isDay(q.get("to")) ? q.get("to") : today;
  return from <= to ? { from, to } : { from: to, to: from };
}

function loggedIn(request) {
  if (!PASSWORD) return !ONLINE; // on a PC without a password: open
  const m = /(?:^|;\s*)cm_session=([a-f0-9]+)/.exec(request.headers.get("cookie") ?? "");
  return Boolean(m && same(m[1], sessionToken()));
}

function origin(request) {
  const u = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") || u.host;
  const proto = request.headers.get("x-forwarded-proto") || u.protocol.replace(":", "");
  return `${proto}://${host}`;
}

function connectorFile(name) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const dir of [path.join(here, "..", "connector"), path.join(process.cwd(), "connector")]) {
    try {
      return fs.readFileSync(path.join(dir, name));
    } catch {
      /* next */
    }
  }
  throw new Error(`The connector file ${name} is missing from the portal`);
}

// Minutes between the Tally PC's checks for "Refresh now"
const pollEvery = () => (hasRedis ? 1 : 10);

const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);

// ─── Routes for the owner ───────────────────────────────────────────────────

const routes = {
  "GET /api/status": async () => statusOf(await load()),

  "GET /api/overview": async (q) => {
    const { from, to } = period(q);
    const branch = q.get("branch") || "";
    const c = await load();
    const rows = R.salesmanRows(c, from, to, branch || null);
    const byBranch = c.settings.companies.filter((co) => !branch || co.id === branch).map((co) => ({ id: co.id, label: co.label, ...R.totals(rows.filter((r) => r.companyId === co.id)) }));
    return { from, to, timeGone: R.timeGone(from, to), rows, byBranch, total: R.totals(rows), trend: R.trend(c, to, (r) => !branch || r.companyId === branch), ...statusOf(c) };
  },

  "GET /api/salesman": async (q) => {
    const { from, to } = period(q);
    const id = q.get("id");
    const c = await load();
    const row = R.salesmanRows(c, from, to).find((r) => r.id === id);
    if (!row) return [404, { error: "No such salesman" }];
    const { parties } = R.partiesOf(c, id, from, to);
    return { from, to, timeGone: R.timeGone(from, to), row, parties, vouchers: R.vouchersOf(c, id, from, to), trend: R.trend(c, to, (r) => r.id === id), ...statusOf(c) };
  },

  "GET /api/party": async (q) => {
    const { from, to } = period(q);
    const c = await load();
    const p = R.partyLedger(c, q.get("salesman"), q.get("name"), from, to);
    if (!p) return [404, { error: "No such party" }];
    return { from, to, ...p, ...statusOf(c) };
  },

  "GET /api/targets": async (q) => {
    const month = /^\d{4}-\d{2}$/.test(q.get("month") ?? "") ? q.get("month") : R.todayIso().slice(0, 7);
    const c = await load();
    const first = `${month}-01`;
    const weeks = [];
    for (let d = R.mondayOf(first); d.slice(0, 7) <= month; d = addDays(d, 7)) weeks.push(d);
    const rows = R.salesmenOf(c.settings).map((s) => {
      const own = c.targets[s.id] ?? {};
      return {
        ...s,
        month: own[`month:${month}`] ?? {},
        weeks: Object.fromEntries(weeks.map((w) => [w, { set: own[`week:${w}`] ?? {}, proRata: R.targetFor({ [s.id]: { ...own, [`week:${w}`]: undefined } }, s.id, w, addDays(w, 6)) }])),
      };
    });
    return { month, weeks, rows, source: c.settings.source, salesBasis: c.settings.salesBasis };
  },

  // { entries: [{ id, key: "month:2026-12" | "week:2026-11-30", sales, recovery }] }
  "POST /api/targets": async (q, b) => {
    const settings = await getSettings();
    const key = `targets:${settings.source}`;
    const targets = structuredClone((await get(key, {})) ?? {});
    const ids = new Set(R.salesmenOf(settings).map((s) => s.id));
    for (const e of b.entries ?? []) {
      if (!ids.has(e.id) || !/^(month:\d{4}-\d{2}|week:\d{4}-\d{2}-\d{2})$/.test(e.key)) continue;
      const v = {};
      for (const f of ["sales", "recovery"]) {
        const n = e[f] === "" || e[f] == null ? null : Number(e[f]);
        if (n != null && Number.isFinite(n) && n >= 0) v[f] = Math.round(n);
      }
      targets[e.id] ??= {};
      if (Object.keys(v).length) targets[e.id][e.key] = v;
      else delete targets[e.id][e.key];
    }
    await set(key, targets);
    return { ok: true };
  },

  "GET /api/settings": async () => {
    const c = await load();
    return { ...c.settings, status: statusOf(c), passwordSet: Boolean(PASSWORD) };
  },

  "POST /api/settings": async (q, b) => {
    const next = await getSettings();
    if (b.source === "demo" || b.source === "tally") next.source = b.source;
    if (b.salesBasis === "gross" || b.salesBasis === "taxable") next.salesBasis = b.salesBasis;
    if (isDay(b.readFrom)) next.readFrom = b.readFrom;
    if (Array.isArray(b.syncTimes)) {
      const times = [...new Set(b.syncTimes.filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))].sort();
      if (times.length) next.syncTimes = times;
    }
    if (b.hours && /^\d{2}:\d{2}$/.test(b.hours.from) && /^\d{2}:\d{2}$/.test(b.hours.to)) next.hours = { from: b.hours.from, to: b.hours.to };
    if (Array.isArray(b.companies)) {
      const used = new Set();
      next.companies = b.companies
        .map((c, i) => {
          let id = String(c.id || c.label || `branch${i + 1}`).toLowerCase().replace(/[^a-z0-9]/g, "") || `branch${i + 1}`;
          while (used.has(id)) id += "x";
          used.add(id);
          return {
            id,
            label: String(c.label || c.name || "").trim(),
            name: String(c.name || "").trim(),
            groups: (Array.isArray(c.groups) ? c.groups : String(c.groups || "").split(",")).map((g) => String(g).trim()).filter(Boolean),
          };
        })
        .filter((c) => c.name);
    }
    await set("settings", next);
    return { ok: true };
  },

  // "Refresh from Tally": the Tally PC picks it up at its next check
  "POST /api/sync": async () => {
    const c = await load();
    if (c.settings.source === "demo") {
      for (const co of c.settings.companies) await set(`snap:demo:${co.id}`, demoSnapshot(co, { from: c.settings.readFrom, to: R.todayIso() }));
      return { ok: true, message: "Demo figures made again" };
    }
    if (!c.connector.keyHash) return [400, { error: "No Tally PC is connected yet. Settings > Tally PC > Download the Tally connector." }];
    const at = new Date().toISOString();
    await set("connector", { ...c.connector, refreshRequested: true, refreshAskedAt: at });
    await rset("cm:refresh", at);
    const hm = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(11, 16);
    const inHours = hm >= c.settings.hours.from && hm <= c.settings.hours.to;
    return {
      ok: true,
      message: inHours
        ? `Asked. The Tally PC starts the update ${hasRedis ? "within a minute" : `within ${pollEvery()} minutes`}; it takes a few minutes.`
        : `Asked. It is outside office hours (${c.settings.hours.from}–${c.settings.hours.to}), so the Tally PC sends it when office hours begin, or when it is next started.`,
    };
  },

  // A new key for the Tally PC, in a ready-to-run zip. The previous key stops working.
  "POST /api/connector/download": async (q, b, request) => {
    const key = `cmk_${crypto.randomBytes(24).toString("hex")}`;
    const connector = (await get("connector", {})) ?? {};
    const conf = { url: origin(request), key, tally: { host: "localhost", port: 9000 } };
    const files = ["connector.js", "tally.js", "start-connector.bat", "README.txt"].map((name) => ({ name: `citymotors-connector/${name}`, data: connectorFile(name) }));
    files.push({ name: "citymotors-connector/connector.json", data: JSON.stringify(conf, null, 2) });
    files.push({ name: "citymotors-connector/package.json", data: JSON.stringify({ name: "citymotors-connector", private: true, type: "module" }, null, 2) });
    const body = zip(files);
    await set("connector", { ...connector, keyHash: sha(key), issuedAt: new Date().toISOString(), lastSeen: null, version: null });
    await rset("cm:keyhash", sha(key));
    return new Response(body, { status: 200, headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="citymotors-connector.zip"', "Cache-Control": "no-store" } });
  },
};

// ─── Routes for the Tally PC (key in Authorization: Bearer) ─────────────────

const connectorRoutes = {
  // Read at each update: what to read from Tally
  "GET /api/connector/config": async (q, b, request, c) => {
    await set("connector", { ...c.connector, lastSeen: new Date().toISOString(), version: request.headers.get("x-connector-version"), refreshRequested: false });
    await rdel("cm:refresh");
    const s = c.settings;
    return { companies: s.companies, readFrom: s.readFrom, syncTimes: s.syncTimes, hours: s.hours, pollEvery: pollEvery() };
  },

  "POST /api/connector/upload": async (q, b, request, c) => {
    const raw = Buffer.from(await request.arrayBuffer());
    let data;
    try {
      data = JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw).toString("utf8"));
    } catch {
      return [400, { error: "Unreadable upload" }];
    }
    const company = c.settings.companies.find((co) => co.id === data.company);
    const snap = data.snapshot;
    if (!company || !snap || !Array.isArray(snap.ledgers)) return [400, { error: "Unknown branch or bad data" }];
    await set(`snap:tally:${company.id}`, snap);
    const status = structuredClone(c.status);
    status[company.id] = { ok: true, at: snap.readAt, ledgers: snap.ledgers.length };
    await set("status", status);
    // The first real figures: show them instead of the demo
    if (c.settings.source === "demo") await set("settings", { ...(await get("settings", {})), source: "tally" });
    return { ok: true };
  },

  "POST /api/connector/error": async (q, b, request, c) => {
    const status = structuredClone(c.status);
    const id = String(b.company ?? "");
    if (!c.settings.companies.some((co) => co.id === id)) return [400, { error: "Unknown branch" }];
    status[id] = { ...(status[id] ?? {}), ok: false, error: String(b.message ?? "").slice(0, 500), failedAt: new Date().toISOString() };
    await set("status", status);
    return { ok: true };
  },
};

// ─── The handler ────────────────────────────────────────────────────────────

export async function handle(request) {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname.replace(/\/+$/, "")}`;
  try {
    if (route === "POST /api/login") {
      const b = await request.json().catch(() => ({}));
      if (ONLINE && !PASSWORD) return json(500, { error: "The owner's password is not set: add OWNER_PASSWORD in Vercel (Settings > Environment Variables) and redeploy." });
      if (!PASSWORD || (typeof b.password === "string" && same(sha(b.password), sha(PASSWORD)))) {
        const secure = origin(request).startsWith("https") ? "; Secure" : "";
        return json(200, { ok: true }, { "Set-Cookie": `cm_session=${sessionToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}` });
      }
      await new Promise((r) => setTimeout(r, 800));
      return json(401, { error: "Wrong password" });
    }
    if (route === "POST /api/logout") return json(200, { ok: true }, { "Set-Cookie": "cm_session=; Path=/; Max-Age=0" });

    // The Tally PC's check for "Refresh now": from Redis when there is one, so the database can sleep
    if (route === "GET /api/connector/poll") {
      const auth = /^Bearer\s+(\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
      const out = { pollEvery: pollEvery() };
      if (hasRedis) {
        const keyHash = (await rget("cm:keyhash")) ?? (await get("connector", {}))?.keyHash;
        if (!auth || !keyHash || !same(sha(auth), keyHash)) return json(401, { error: "Wrong key" });
        await rset("cm:seen", new Date().toISOString());
        return json(200, { ...out, refresh: Boolean(await rget("cm:refresh")) });
      }
      const connector = (await get("connector", {})) ?? {};
      if (!auth || !connector.keyHash || !same(sha(auth), connector.keyHash)) return json(401, { error: "Wrong key" });
      await set("connector", { ...connector, lastSeen: new Date().toISOString() });
      return json(200, { ...out, refresh: Boolean(connector.refreshRequested) });
    }

    if (connectorRoutes[route]) {
      const c = await load();
      const auth = /^Bearer\s+(\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (!auth || !c.connector.keyHash || !same(sha(auth), c.connector.keyHash)) return json(401, { error: "Wrong key" });
      const b = request.method === "POST" && route !== "POST /api/connector/upload" ? await request.json().catch(() => ({})) : null;
      const out = await connectorRoutes[route](url.searchParams, b, request, c);
      return Array.isArray(out) ? json(out[0], out[1]) : json(200, out);
    }

    const handler = routes[route];
    if (!handler) return json(404, { error: "Not found" });
    if (!loggedIn(request)) return json(401, { error: "login", passwordSet: Boolean(PASSWORD) });
    const b = request.method === "POST" ? await request.json().catch(() => ({})) : null;
    const out = await handler(url.searchParams, b, request);
    if (out instanceof Response) return out;
    return Array.isArray(out) ? json(out[0], out[1]) : json(200, out);
  } catch (error) {
    console.error(error);
    return json(500, { error: String(error?.message ?? error) });
  }
}
