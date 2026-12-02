// City Motors Tally connector: runs on the PC where TallyPrime is open, reads
// the salesman groups from Tally (read only) and sends them to the portal.
//
// Start it with start-connector.bat (or: node connector.js). Keep the window open.
// Press Enter in the window to send an update at once.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { readCompany } from "./tally.js";

const VERSION = "1.0.0";
const here = path.dirname(fileURLToPath(import.meta.url));
const cacheDir = path.join(here, "cache");
fs.mkdirSync(cacheDir, { recursive: true });

let conf;
try {
  conf = JSON.parse(fs.readFileSync(path.join(here, "connector.json"), "utf8"));
} catch {
  console.error("connector.json is missing. Download the connector again from the portal: Settings > Tally PC.");
  process.exit(1);
}
const url = String(conf.url).replace(/\/+$/, "");
// Where the portal answers the connector: the City Motors portal, or the MVC portal's City Motors module
const api = String(conf.api || "/api/connector").replace(/\/+$/, "");
const tally = { host: conf.tally?.host || "localhost", port: Number(conf.tally?.port) || 9000 };

const ist = () => new Date(Date.now() + 5.5 * 3600_000).toISOString();
const todayIst = () => ist().slice(0, 10);
const log = (msg) => console.log(`[${ist().slice(0, 16).replace("T", " ")}] ${msg}`);

async function cloud(method, p, body, type = "application/json") {
  const res = await fetch(url + api + p, {
    method,
    headers: { Authorization: `Bearer ${conf.key}`, "X-Connector-Version": VERSION, ...(body && { "Content-Type": type }) },
    body: body && (type === "application/json" ? JSON.stringify(body) : body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (res.status === 401) throw Object.assign(new Error("The portal refused this connector's key. Download the connector again from the portal (Settings > Tally PC)."), { fatal: true });
  if (!res.ok) throw new Error(`Portal: ${data.error || res.statusText}`);
  return data;
}

const firstOfPrevMonth = (day) => {
  let [y, m] = day.split("-").map(Number);
  m -= 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }
  return `${y}-${String(m).padStart(2, "0")}-01`;
};

// A quick update read only the recent vouchers: keep the older ones from the last full read
function merge(old, fresh, from) {
  const oldByName = new Map(old.ledgers.map((l) => [l.name, l]));
  const ledgers = fresh.ledgers.map((l) => {
    const before = (oldByName.get(l.name)?.entries ?? []).filter((e) => e.d < from);
    const entries = [...before, ...l.entries];
    const moved = entries.reduce((s, e) => s + e.dr - e.cr, 0);
    return { ...l, entries, opening: Math.round((l.closing - moved) * 100) / 100 };
  });
  return { ...fresh, from: old.from, ledgers };
}

async function syncCompany(company, config, reason) {
  const cacheFile = path.join(cacheDir, `${company.id}.json`);
  let cache = null;
  try {
    cache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  } catch {
    /* first read */
  }
  const today = todayIst();
  const groupsKey = company.name + "|" + company.groups.join(",");
  const full = !cache || cache.fullDay !== today || cache.readFrom !== config.readFrom || cache.groupsKey !== groupsKey || false;
  const vouchersFrom = full ? undefined : firstOfPrevMonth(today);
  log(`${company.label}: reading Tally (${full ? `everything from ${config.readFrom}` : `vouchers from ${vouchersFrom}`})…`);
  try {
    let snap = await readCompany(tally, company, { from: config.readFrom, to: today, vouchersFrom }, (m) => process.stdout.write(`  ${m}        \r`));
    if (!full) snap = merge(cache.snapshot, snap, vouchersFrom);
    fs.writeFileSync(cacheFile, JSON.stringify({ fullDay: full ? today : cache.fullDay, readFrom: config.readFrom, groupsKey, snapshot: snap }));
    const gz = zlib.gzipSync(JSON.stringify({ company: company.id, snapshot: snap }));
    await cloud("POST", "/upload", gz, "application/octet-stream");
    log(`${company.label}: sent ${snap.ledgers.length} parties (${Math.round(gz.length / 1024)} KB)${snap.missingGroups.length ? `. Groups not found in Tally: ${snap.missingGroups.join(", ")}` : ""}`);
  } catch (error) {
    if (error.fatal) throw error;
    log(`${company.label}: FAILED: ${error.message}`);
    try {
      await cloud("POST", "/error", { company: company.id, message: error.message });
    } catch {
      /* the portal is out of reach too */
    }
  }
}

let config = null;
let pollEvery = 10;
let lastPoll = 0;
let lastSync = 0; // when the last update finished (ms)
let busy = false;
let forced = null;

const hmNow = () => ist().slice(11, 16);
const inOfficeHours = () => config && hmNow() >= config.hours.from && hmNow() <= config.hours.to;
// The time (ms) of the latest update time already reached today, if any
function lastSlot() {
  const today = todayIst();
  const reached = (config?.syncTimes ?? []).filter((t) => t <= hmNow()).sort();
  if (!reached.length) return 0;
  return Date.parse(`${today}T${reached[reached.length - 1]}:00+05:30`);
}

async function update(reason) {
  config = await cloud("GET", "/config");
  pollEvery = config.pollEvery || pollEvery;
  log(`Update (${reason})`);
  for (const c of config.companies) await syncCompany(c, config, reason);
  lastSync = Date.now();
  const next = config.syncTimes.find((t) => t > hmNow());
  log(`Done. Next update at ${next ?? `${config.syncTimes[0]} tomorrow`}. Press Enter to update now.`);
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    if (forced) {
      const r = forced;
      forced = null;
      await update(r);
    } else if (!lastSync) {
      await update("start");
    } else if (lastSlot() > lastSync) {
      // an update time has come (or was missed while the PC was off)
      await update("scheduled");
    } else if (inOfficeHours() && Date.now() - lastPoll >= (Number(process.env.CM_POLL_MS) || pollEvery * 60_000 - 5000)) {
      // "Refresh now" pressed on the portal? (outside office hours nothing is asked)
      lastPoll = Date.now();
      const p = await cloud("GET", "/poll");
      pollEvery = p.pollEvery || pollEvery;
      if (p.refresh) await update("Refresh now, from the portal");
    }
  } catch (error) {
    log(error.message);
    if (error.fatal) process.exit(1);
  } finally {
    busy = false;
  }
}

console.log(`City Motors Tally connector ${VERSION}\nPortal: ${url}\nTally:  ${tally.host}:${tally.port}\nKeep this window open. Press Enter to send an update now.\n`);
process.stdin.on("data", () => {
  forced = "asked here";
  tick();
});
tick();
setInterval(tick, Number(process.env.CM_TICK_MS) || 15_000);
