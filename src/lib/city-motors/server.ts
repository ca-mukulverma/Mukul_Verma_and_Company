// City Motors (a client; Maruti parts dealer): salesmen's targets, sales and
// recovery from its Tally, for Admin. docs/CITY_MOTORS.md
//
// The City Motors Tally connector (city-motors-portal/connector) runs on City
// Motors' Tally PC, reads Tally (read only) and sends each branch's party
// ledgers here. Its once-a-minute check for "Refresh now" is answered from
// Redis, so it never wakes the database.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { redis } from "@/lib/redis";
import * as R from "./report";
import { zip } from "./zip";
import { DEFAULT_SETTINGS, type CmStatus, type Ctx, type Settings, type Snapshot, type Targets } from "./shared";

const DAY = 86_400;
const RK = { refresh: "citymotors:refresh", keyHash: "citymotors:keyhash", seen: "citymotors:seen" };
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const istNow = () => new Date(Date.now() + 5.5 * 3600_000).toISOString();

type Connector = { keyHash?: string; issuedAt?: string; lastSeen?: string | null; version?: string | null; refreshRequested?: boolean; refreshAskedAt?: string | null };
type Status = Record<string, { ok: boolean; at?: string; error?: string; failedAt?: string; ledgers?: number }>;

// ─── Storage: one gzipped JSON value per key ────────────────────────────────

// Values this server instance has read, by their update time
const cache = new Map<string, { at: number; value: unknown }>();

async function getMany(keys: string[]): Promise<Record<string, unknown>> {
  const stamps = await prisma.cityMotorsData.findMany({ where: { key: { in: keys } }, select: { key: true, updatedAt: true } });
  const stale = stamps.filter((r) => cache.get(r.key)?.at !== r.updatedAt.getTime()).map((r) => r.key);
  if (stale.length) {
    const rows = await prisma.cityMotorsData.findMany({ where: { key: { in: stale } } });
    for (const r of rows) cache.set(r.key, { at: r.updatedAt.getTime(), value: JSON.parse(zlib.gunzipSync(Buffer.from(r.value)).toString("utf8")) });
  }
  const present = new Set(stamps.map((r) => r.key));
  return Object.fromEntries(keys.map((k) => [k, present.has(k) ? cache.get(k)?.value : undefined]));
}

async function get<T>(key: string, fallback: T): Promise<T> {
  const v = (await getMany([key]))[key];
  return v === undefined ? fallback : (v as T);
}

async function put(key: string, value: unknown) {
  const data = zlib.gzipSync(JSON.stringify(value));
  const row = await prisma.cityMotorsData.upsert({ where: { key }, create: { key, value: data }, update: { value: data }, select: { updatedAt: true } });
  cache.set(key, { at: row.updatedAt.getTime(), value });
}

// ─── Loading ────────────────────────────────────────────────────────────────

async function getSettings(): Promise<Settings> {
  const saved = await get<Partial<Settings>>("settings", {});
  return { ...DEFAULT_SETTINGS, ...saved, hours: { ...DEFAULT_SETTINGS.hours, ...(saved.hours ?? {}) } };
}

type Loaded = Ctx & { status: Status; connector: Connector; seen: string | null };

async function load(): Promise<Loaded> {
  const settings = await getSettings();
  const snapKeys = settings.companies.map((c) => `snap:${c.id}`);
  const got = await getMany(["targets", "status", "connector", ...snapKeys]);
  const snapshots: Record<string, Snapshot | null> = {};
  settings.companies.forEach((c, i) => (snapshots[c.id] = (got[snapKeys[i]] as Snapshot) ?? null));
  const seen = await redis.get(RK.seen).catch(() => null);
  return { settings, snapshots, targets: (got.targets as Targets) ?? {}, status: (got.status as Status) ?? {}, connector: (got.connector as Connector) ?? {}, seen };
}

function statusOf(c: Loaded): CmStatus {
  const k = c.connector;
  const lastSeen = c.seen && (!k.lastSeen || c.seen > k.lastSeen) ? c.seen : k.lastSeen ?? null;
  return {
    today: R.todayIso(),
    salesBasis: c.settings.salesBasis,
    syncTimes: c.settings.syncTimes,
    hours: c.settings.hours,
    branches: c.settings.companies.map((co) => {
      const st = c.status[co.id];
      const snap = c.snapshots[co.id];
      return {
        id: co.id,
        label: co.label,
        name: co.name,
        readAt: snap?.readAt ?? null,
        ok: st ? st.ok : snap ? true : null,
        error: st?.ok === false ? st.error ?? null : null,
        failedAt: st?.failedAt ?? null,
        missingGroups: snap?.missingGroups ?? [],
      };
    }),
    tallyPc: { connected: Boolean(k.keyHash), lastSeen, version: k.version ?? null, refreshRequested: Boolean(k.refreshRequested), refreshAskedAt: k.refreshAskedAt ?? null },
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
function period(q: URLSearchParams) {
  const today = R.todayIso();
  const from = isDay(q.get("from")) ? q.get("from")! : `${today.slice(0, 7)}-01`;
  const to = isDay(q.get("to")) ? q.get("to")! : today;
  return from <= to ? { from, to } : { from: to, to: from };
}
const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);

// The connector's files, sent in the download (city-motors-portal/connector, see next.config.ts)
function connectorFile(name: string) {
  return fs.readFileSync(path.join(process.cwd(), "city-motors-portal", "connector", name));
}

function origin(request: Request) {
  const u = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") || u.host;
  const proto = request.headers.get("x-forwarded-proto") || u.protocol.replace(":", "");
  return `${proto}://${host}`;
}

// ─── For Admin ──────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a request body, checked field by field
type Handler = (q: URLSearchParams, body: any, request: Request) => Promise<unknown>;

const adminRoutes: Record<string, Handler> = {
  "GET status": async () => statusOf(await load()),

  "GET overview": async (q) => {
    const { from, to } = period(q);
    const branch = q.get("branch") || "";
    const c = await load();
    const rows = R.salesmanRows(c, from, to, branch || null);
    const byBranch = c.settings.companies.filter((co) => !branch || co.id === branch).map((co) => ({ id: co.id, label: co.label, ...R.totals(rows.filter((r) => r.companyId === co.id)) }));
    return { from, to, timeGone: R.timeGone(from, to), rows, byBranch, total: R.totals(rows), trend: R.trend(c, to, (r) => !branch || r.companyId === branch), status: statusOf(c) };
  },

  "GET salesman": async (q) => {
    const { from, to } = period(q);
    const id = q.get("id") ?? "";
    const c = await load();
    const row = R.salesmanRows(c, from, to).find((r) => r.id === id);
    if (!row) return json({ error: "No such salesman" }, 404);
    const { parties } = R.partiesOf(c, id, from, to)!;
    return { from, to, timeGone: R.timeGone(from, to), row, parties, vouchers: R.vouchersOf(c, id, from, to), trend: R.trend(c, to, (r) => r.id === id), status: statusOf(c) };
  },

  "GET party": async (q) => {
    const { from, to } = period(q);
    const c = await load();
    const p = R.partyLedger(c, q.get("salesman") ?? "", q.get("name") ?? "", from, to);
    if (!p) return json({ error: "No such party" }, 404);
    return { from, to, ...p, status: statusOf(c) };
  },

  "GET targets": async (q) => {
    const month = /^\d{4}-\d{2}$/.test(q.get("month") ?? "") ? q.get("month")! : R.todayIso().slice(0, 7);
    const c = await load();
    const weeks: string[] = [];
    for (let d = R.mondayOf(`${month}-01`); d.slice(0, 7) <= month; d = addDays(d, 7)) weeks.push(d);
    const rows = R.salesmenOf(c.settings).map((s) => {
      const own = c.targets[s.id] ?? {};
      return {
        ...s,
        month: own[`month:${month}`] ?? {},
        weeks: Object.fromEntries(weeks.map((w) => [w, { set: own[`week:${w}`] ?? {}, proRata: R.targetFor({ [s.id]: { ...own, [`week:${w}`]: undefined } }, s.id, w, addDays(w, 6)) }])),
      };
    });
    return { month, weeks, rows, salesBasis: c.settings.salesBasis };
  },

  // { entries: [{ id, key: "month:2026-12" | "week:2026-11-30", sales, recovery }] }
  "POST targets": async (q, b) => {
    const settings = await getSettings();
    const targets: Targets = structuredClone(await get<Targets>("targets", {}));
    const ids = new Set(R.salesmenOf(settings).map((s) => s.id));
    for (const e of Array.isArray(b?.entries) ? b.entries : []) {
      if (!ids.has(e.id) || !/^(month:\d{4}-\d{2}|week:\d{4}-\d{2}-\d{2})$/.test(e.key)) continue;
      const v: { sales?: number; recovery?: number } = {};
      for (const f of ["sales", "recovery"] as const) {
        const n = e[f] === "" || e[f] == null ? null : Number(e[f]);
        if (n != null && Number.isFinite(n) && n >= 0) v[f] = Math.round(n);
      }
      targets[e.id] ??= {};
      if (Object.keys(v).length) targets[e.id][e.key] = v;
      else delete targets[e.id][e.key];
    }
    await put("targets", targets);
    return { ok: true };
  },

  "GET settings": async () => {
    const c = await load();
    return { ...c.settings, status: statusOf(c) };
  },

  "POST settings": async (q, b) => {
    const next = await getSettings();
    if (b.salesBasis === "gross" || b.salesBasis === "taxable") next.salesBasis = b.salesBasis;
    if (isDay(b.readFrom)) next.readFrom = b.readFrom;
    if (Array.isArray(b.syncTimes)) {
      const times = [...new Set<string>(b.syncTimes.filter((t: unknown) => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))].sort();
      if (times.length) next.syncTimes = times;
    }
    if (b.hours && /^\d{2}:\d{2}$/.test(b.hours.from) && /^\d{2}:\d{2}$/.test(b.hours.to)) next.hours = { from: b.hours.from, to: b.hours.to };
    if (Array.isArray(b.companies)) {
      const used = new Set<string>();
      next.companies = b.companies
        .map((c: Record<string, unknown>, i: number) => {
          let id = String(c.id || c.label || `branch${i + 1}`).toLowerCase().replace(/[^a-z0-9]/g, "") || `branch${i + 1}`;
          while (used.has(id)) id += "x";
          used.add(id);
          return {
            id,
            label: String(c.label || c.name || "").trim().slice(0, 60),
            name: String(c.name || "").trim().slice(0, 150),
            groups: (Array.isArray(c.groups) ? c.groups : String(c.groups || "").split(","))
              .map((g: unknown) => String(g).trim().slice(0, 100))
              .filter(Boolean),
          };
        })
        .filter((c: { name: string }) => c.name);
    }
    await put("settings", next);
    return { ok: true };
  },

  // "Refresh now": the Tally PC picks it up at its next check (once a minute, in office hours)
  "POST sync": async () => {
    const c = await load();
    if (!c.connector.keyHash) return json({ error: "City Motors' Tally PC is not connected yet: Settings › Download the Tally connector." }, 400);
    const at = new Date().toISOString();
    await put("connector", { ...c.connector, refreshRequested: true, refreshAskedAt: at });
    await redis.set(RK.refresh, at, "EX", DAY);
    const hm = istNow().slice(11, 16);
    const inHours = hm >= c.settings.hours.from && hm <= c.settings.hours.to;
    return {
      ok: true,
      message: inHours
        ? "Asked. City Motors' Tally PC starts the update within a minute; it takes a few minutes."
        : `Asked. It is outside office hours (${c.settings.hours.from}–${c.settings.hours.to}), so the Tally PC sends it when office hours begin, or when it is next started.`,
    };
  },

  // A new key for the Tally PC, in a ready-to-run zip. The previous key stops working.
  "POST connector/download": async (q, b, request) => {
    const key = `cmk_${crypto.randomBytes(24).toString("hex")}`;
    const connector = await get<Connector>("connector", {});
    const conf = { url: origin(request), api: "/api/city-motors/connector", key, tally: { host: "localhost", port: 9000 } };
    const files = ["connector.js", "tally.js", "start-connector.bat", "README.txt"].map((name) => ({ name: `citymotors-connector/${name}`, data: connectorFile(name) }));
    files.push({ name: "citymotors-connector/connector.json", data: Buffer.from(JSON.stringify(conf, null, 2)) });
    files.push({ name: "citymotors-connector/package.json", data: Buffer.from(JSON.stringify({ name: "citymotors-connector", private: true, type: "module" }, null, 2)) });
    const body = zip(files);
    await put("connector", { ...connector, keyHash: sha(key), issuedAt: new Date().toISOString(), lastSeen: null, version: null, refreshRequested: false });
    await redis.set(RK.keyHash, sha(key));
    await redis.del(RK.seen, RK.refresh);
    return new NextResponse(new Uint8Array(body), {
      status: 200,
      headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="citymotors-connector.zip"', "Cache-Control": "no-store" },
    });
  },
};

// ─── For City Motors' Tally PC (key in Authorization: Bearer) ───────────────

const bearer = (request: Request) => /^Bearer\s+(\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";

// The check for "Refresh now", once a minute in office hours: Redis only
async function poll(request: Request) {
  const auth = bearer(request);
  let keyHash = await redis.get(RK.keyHash);
  if (!keyHash) {
    // Redis was emptied: take the key from the database once
    keyHash = (await get<Connector>("connector", {})).keyHash ?? null;
    if (keyHash) await redis.set(RK.keyHash, keyHash);
  }
  if (!auth || !keyHash || !same(sha(auth), keyHash)) return json({ error: "Wrong key" }, 401);
  await redis.set(RK.seen, new Date().toISOString(), "EX", 30 * DAY);
  return json({ pollEvery: 1, refresh: Boolean(await redis.get(RK.refresh)) });
}

type ConnectorHandler = (request: Request, c: Loaded) => Promise<unknown>;

const connectorRoutes: Record<string, ConnectorHandler> = {
  // At each update: what to read from Tally
  "GET connector/config": async (request, c) => {
    await put("connector", { ...c.connector, lastSeen: new Date().toISOString(), version: request.headers.get("x-connector-version"), refreshRequested: false });
    await redis.del(RK.refresh);
    const s = c.settings;
    return { companies: s.companies, readFrom: s.readFrom, syncTimes: s.syncTimes, hours: s.hours, pollEvery: 1 };
  },

  // A branch's party ledgers (gzipped JSON)
  "POST connector/upload": async (request, c) => {
    const raw = Buffer.from(await request.arrayBuffer());
    let data: { company?: string; snapshot?: Snapshot };
    try {
      data = JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw).toString("utf8"));
    } catch {
      return json({ error: "Unreadable upload" }, 400);
    }
    const company = c.settings.companies.find((co) => co.id === data.company);
    const snap = data.snapshot;
    if (!company || !snap || !Array.isArray(snap.ledgers) || !isDay(snap.from)) return json({ error: "Unknown branch or bad data" }, 400);
    await put(`snap:${company.id}`, snap);
    await put("status", { ...c.status, [company.id]: { ok: true, at: snap.readAt, ledgers: snap.ledgers.length } });
    return { ok: true };
  },

  "POST connector/error": async (request, c) => {
    const b = await request.json().catch(() => ({}));
    const id = String(b.company ?? "");
    if (!c.settings.companies.some((co) => co.id === id)) return json({ error: "Unknown branch" }, 400);
    await put("status", { ...c.status, [id]: { ...(c.status[id] ?? {}), ok: false, error: String(b.message ?? "").slice(0, 500), failedAt: new Date().toISOString() } });
    return { ok: true };
  },
};

// ─── The route: /api/city-motors/<path> ─────────────────────────────────────

export async function handleCityMotors(request: Request, pathParts: string[]) {
  const route = `${request.method} ${pathParts.join("/")}`;
  try {
    if (route === "GET connector/poll") return await poll(request);
    if (connectorRoutes[route]) {
      const c = await load();
      const auth = bearer(request);
      if (!auth || !c.connector.keyHash || !same(sha(auth), c.connector.keyHash)) return json({ error: "Wrong key" }, 401);
      const out = await connectorRoutes[route](request, c);
      return out instanceof Response ? out : json(out);
    }
    const handler = adminRoutes[route];
    if (!handler) return json({ error: "Not found" }, 404);
    const user = getSessionUser(await getServerSession(authOptions));
    if (!user) return json({ error: "Please sign in" }, 401);
    if (user.role !== "ADMIN") return json({ error: "Only Admin sees City Motors" }, 403);
    const body = request.method === "POST" ? await request.json().catch(() => ({})) : null;
    const out = await handler(new URL(request.url).searchParams, body, request);
    return out instanceof Response ? out : json(out);
  } catch (error) {
    console.error("City Motors:", error);
    return json({ error: "Something went wrong. Try again." }, 500);
  }
}
