// City Motors: salesman targets, sales and recovery from Tally.
// Run with:  node server.js   (Node 18 or later; no packages to install)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { DATA_DIR, getSettings, saveSettings, getSnapshot, saveSnapshot, getTargets, saveTargets, getSyncStatus, saveSyncStatus } from "./lib/store.js";
import { readCompany, openCompanies, companyGroups } from "./lib/tally.js";
import { demoSnapshot, demoTargets } from "./lib/demo.js";
import * as R from "./lib/report.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const PUBLIC = path.join(here, "public");

// ─── Data in memory ─────────────────────────────────────────────────────────

let settings = getSettings();
const snapshots = {}; // source -> companyId -> snapshot
function snapshotsOf(source) {
  snapshots[source] ??= {};
  for (const c of settings.companies) if (!(c.id in snapshots[source])) snapshots[source][c.id] = getSnapshot(source, c.id);
  return snapshots[source];
}
function ctx() {
  return { settings, snapshots: snapshotsOf(settings.source), targets: getTargets(settings.source) };
}

// ─── Sync ───────────────────────────────────────────────────────────────────

const running = new Map(); // companyId -> progress message
let syncStatus = getSyncStatus();

async function syncCompany(company, trigger) {
  if (running.has(company.id)) return;
  running.set(company.id, "Starting");
  const source = settings.source;
  const period = { from: settings.readFrom, to: R.todayIso() };
  const st = (syncStatus[`${source}:${company.id}`] ??= {});
  st.startedAt = new Date().toISOString();
  st.trigger = trigger;
  try {
    const snap =
      source === "demo" ? demoSnapshot(company, period) : await readCompany(settings.tally, company, period, (msg) => running.set(company.id, msg));
    saveSnapshot(source, company.id, snap);
    snapshotsOf(source)[company.id] = snap;
    Object.assign(st, { ok: true, at: snap.readAt, error: null, ledgers: snap.ledgers.length, missingGroups: snap.missingGroups });
    console.log(`[sync] ${company.label}: ${snap.ledgers.length} party ledgers read (${trigger})`);
  } catch (error) {
    Object.assign(st, { ok: false, failedAt: new Date().toISOString(), error: String(error?.message ?? error) });
    console.error(`[sync] ${company.label} failed: ${st.error}`);
  } finally {
    running.delete(company.id);
    saveSyncStatus(syncStatus);
  }
}

async function syncAll(trigger) {
  // One company at a time, so Tally is not asked for two at once
  for (const c of settings.companies) await syncCompany(c, trigger);
  if (settings.source === "demo") {
    const t = getTargets("demo");
    if (!Object.keys(t).length) saveTargets("demo", demoTargets(settings.companies, snapshotsOf("demo")));
  }
}

// At the sync times (India time), once a minute check
let lastSlot = "";
setInterval(() => {
  const now = new Date(Date.now() + 5.5 * 3600_000).toISOString();
  const hm = now.slice(11, 16);
  const slot = `${now.slice(0, 10)} ${hm}`;
  if (settings.syncTimes.includes(hm) && slot !== lastSlot) {
    lastSlot = slot;
    syncAll("scheduled");
  }
}, 30_000);

// ─── Login (only when a password is set) ────────────────────────────────────

const secretFile = path.join(DATA_DIR, ".secret");
let secret;
try {
  secret = fs.readFileSync(secretFile, "utf8");
} catch {
  secret = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(secretFile, secret);
}
const sign = (v) => crypto.createHmac("sha256", secret).update(v).digest("hex");
const tokenFor = (pw) => sign(`login:${pw}`);
function loggedIn(req) {
  if (!settings.password) return true;
  const cookie = /(?:^|;\s*)cm_session=([a-f0-9]+)/.exec(req.headers.cookie ?? "");
  return Boolean(cookie && cookie[1] === tokenFor(settings.password));
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

async function body(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) throw new Error("Too large");
  }
  return raw ? JSON.parse(raw) : {};
}

const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
function period(q) {
  const today = R.todayIso();
  const from = isDay(q.get("from")) ? q.get("from") : `${today.slice(0, 7)}-01`;
  const to = isDay(q.get("to")) ? q.get("to") : today;
  return from <= to ? { from, to } : { from: to, to: from };
}

function branchStatus() {
  return settings.companies.map((c) => {
    const st = syncStatus[`${settings.source}:${c.id}`] ?? {};
    const snap = snapshotsOf(settings.source)[c.id];
    return {
      id: c.id,
      label: c.label,
      name: c.name,
      readAt: snap?.readAt ?? null,
      ok: st.ok ?? null,
      error: st.ok === false ? st.error : null,
      failedAt: st.failedAt ?? null,
      running: running.get(c.id) ?? null,
      missingGroups: snap?.missingGroups ?? [],
    };
  });
}

const api = {
  "GET /api/status": () => ({ source: settings.source, salesBasis: settings.salesBasis, branches: branchStatus(), today: R.todayIso(), syncTimes: settings.syncTimes }),

  "GET /api/overview": (q) => {
    const { from, to } = period(q);
    const branch = q.get("branch") || "";
    const c = ctx();
    const rows = R.salesmanRows(c, from, to, branch || null);
    const byBranch = settings.companies
      .filter((co) => !branch || co.id === branch)
      .map((co) => ({ id: co.id, label: co.label, ...R.totals(rows.filter((r) => r.companyId === co.id)) }));
    return {
      from,
      to,
      timeGone: R.timeGone(from, to),
      rows,
      byBranch,
      total: R.totals(rows),
      trend: R.trend(c, to, (r) => !branch || r.companyId === branch),
      ...api["GET /api/status"](),
    };
  },

  "GET /api/salesman": (q) => {
    const { from, to } = period(q);
    const id = q.get("id");
    const c = ctx();
    const row = R.salesmanRows(c, from, to).find((r) => r.id === id);
    if (!row) return [404, { error: "No such salesman" }];
    const { parties } = R.partiesOf(c, id, from, to);
    return { from, to, timeGone: R.timeGone(from, to), row, parties, vouchers: R.vouchersOf(c, id, from, to), trend: R.trend(c, to, (r) => r.id === id), ...api["GET /api/status"]() };
  },

  "GET /api/party": (q) => {
    const { from, to } = period(q);
    const p = R.partyLedger(ctx(), q.get("salesman"), q.get("name"), from, to);
    if (!p) return [404, { error: "No such party" }];
    return { from, to, ...p, ...api["GET /api/status"]() };
  },

  "GET /api/targets": (q) => {
    const month = /^\d{4}-\d{2}$/.test(q.get("month") ?? "") ? q.get("month") : R.todayIso().slice(0, 7);
    const targets = getTargets(settings.source);
    // the Mondays of weeks that start in this month
    const weeks = [];
    const first = `${month}-01`;
    for (let d = R.mondayOf(first); d.slice(0, 7) <= month; d = new Date(Date.parse(d) + 7 * 86_400_000).toISOString().slice(0, 10)) {
      if (d.slice(0, 7) === month || d < first) weeks.push(d);
    }
    const rows = R.salesmenOf(settings).map((s) => ({
      ...s,
      month: targets[s.id]?.[`month:${month}`] ?? {},
      weeks: Object.fromEntries(weeks.map((w) => [w, { set: targets[s.id]?.[`week:${w}`] ?? {}, proRata: R.targetFor({ [s.id]: { ...targets[s.id], [`week:${w}`]: undefined } }, s.id, w, new Date(Date.parse(w) + 6 * 86_400_000).toISOString().slice(0, 10)) }])),
    }));
    return { month, weeks, rows, source: settings.source, salesBasis: settings.salesBasis };
  },

  // { entries: [{ id, key: "month:2026-12" | "week:2026-11-30", sales, recovery }] }
  "POST /api/targets": (q, b) => {
    const targets = getTargets(settings.source);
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
    saveTargets(settings.source, targets);
    return { ok: true };
  },

  "GET /api/settings": () => ({ ...settings, password: settings.password ? "********" : "" }),

  "POST /api/settings": async (q, b) => {
    const next = { ...settings };
    if (b.source === "demo" || b.source === "tally") next.source = b.source;
    if (b.salesBasis === "gross" || b.salesBasis === "taxable") next.salesBasis = b.salesBasis;
    if (b.tally) next.tally = { host: String(b.tally.host || "localhost").trim(), port: Number(b.tally.port) || 9000 };
    if (isDay(b.readFrom)) next.readFrom = b.readFrom;
    if (Array.isArray(b.syncTimes)) next.syncTimes = b.syncTimes.filter((t) => /^\d{2}:\d{2}$/.test(t));
    if (Array.isArray(b.companies)) {
      next.companies = b.companies
        .map((c, i) => ({
          id: String(c.id || `branch${i + 1}`).toLowerCase().replace(/[^a-z0-9]/g, "") || `branch${i + 1}`,
          label: String(c.label || c.name || "").trim(),
          name: String(c.name || "").trim(),
          groups: (Array.isArray(c.groups) ? c.groups : String(c.groups || "").split(",")).map((g) => String(g).trim()).filter(Boolean),
        }))
        .filter((c) => c.name);
    }
    if (typeof b.password === "string" && b.password !== "********") next.password = b.password;
    const changedSource = next.source !== settings.source;
    settings = next;
    saveSettings(settings);
    snapshots[settings.source] = undefined; // reload for new companies
    if (changedSource && !Object.values(snapshotsOf(settings.source)).some(Boolean)) syncAll("source changed");
    return { ok: true };
  },

  "POST /api/sync": () => {
    syncAll("manual");
    return { ok: true };
  },

  "POST /api/tally/test": async () => {
    const out = { host: settings.tally.host, port: settings.tally.port };
    try {
      out.open = await openCompanies(settings.tally);
    } catch (error) {
      return { ...out, ok: false, error: error.message };
    }
    out.companies = [];
    for (const c of settings.companies) {
      const isOpen = out.open.some((o) => o.toLowerCase() === c.name.toLowerCase());
      const item = { label: c.label, name: c.name, open: isOpen, groups: [] };
      if (isOpen) {
        try {
          const groups = await companyGroups(settings.tally, c.name);
          item.groups = c.groups.map((g) => {
            const found = groups.find((x) => x.name.toLowerCase() === g.toLowerCase());
            return { name: g, found: Boolean(found), parent: found?.parent ?? null };
          });
        } catch (error) {
          item.error = error.message;
        }
      }
      out.companies.push(item);
    }
    out.ok = true;
    return out;
  },
};

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/api/login" && req.method === "POST") {
      const b = await body(req);
      if (!settings.password || b.password === settings.password) {
        return send(res, 200, { ok: true }, { "Set-Cookie": `cm_session=${tokenFor(settings.password)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` });
      }
      return send(res, 401, { error: "Wrong password" });
    }
    if (url.pathname.startsWith("/api/")) {
      if (!loggedIn(req)) return send(res, 401, { error: "login" });
      const handler = api[`${req.method} ${url.pathname}`];
      if (!handler) return send(res, 404, { error: "Not found" });
      const b = req.method === "POST" ? await body(req) : null;
      const out = await handler(url.searchParams, b);
      return Array.isArray(out) ? send(res, out[0], out[1]) : send(res, 200, out);
    }
    // Static files (the portal itself)
    const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: "Not found" });
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
    fs.createReadStream(file).pipe(res);
  } catch (error) {
    console.error(error);
    send(res, 500, { error: String(error?.message ?? error) });
  }
});

server.listen(PORT, () => {
  console.log(`City Motors portal: http://localhost:${PORT}  (data: ${settings.source === "demo" ? "DEMO figures" : `Tally at ${settings.tally.host}:${settings.tally.port}`})`);
  // First start, or no data yet: read now
  if (!Object.values(snapshotsOf(settings.source)).some(Boolean)) syncAll("first start");
});
