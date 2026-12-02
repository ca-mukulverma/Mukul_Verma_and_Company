// The whole chain as it runs online: the portal (with a password and Redis),
// the connector downloaded from it, and a stand-in TallyPrime.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { COMPANY, startTally } from "./stand-in-tally.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A stand-in Upstash Redis (REST)
function startRedis() {
  const data = new Map();
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.headers.authorization !== "Bearer redis-token") {
        res.writeHead(401);
        return res.end(JSON.stringify({ error: "unauthorized" }));
      }
      const [cmd, key, value] = JSON.parse(body);
      calls.push(cmd);
      let result = null;
      if (cmd === "GET") result = data.get(key) ?? null;
      if (cmd === "SET") data.set(key, value), (result = "OK");
      if (cmd === "DEL") result = data.delete(key) ? 1 : 0;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ result }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ port: server.address().port, data, calls, close: () => server.close() })));
}

async function until(check, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await sleep(200);
  }
}

test("online: login, connector download, updates from Tally, Refresh now", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cm-"));
  const tally = await startTally();
  const redis = await startRedis();
  const port = 18000 + Math.floor(Math.random() * 1000);
  const portal = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), CM_DATA_DIR: path.join(tmp, "data"), OWNER_PASSWORD: "secret pw", KV_REST_API_URL: `http://127.0.0.1:${redis.port}`, KV_REST_API_TOKEN: "redis-token" },
    stdio: "pipe",
  });
  let connector;
  t.after(() => {
    portal.kill();
    connector?.kill();
    tally.close();
    redis.close();
  });
  const base = `http://127.0.0.1:${port}`;
  await until(() => fetch(`${base}/`).then((r) => r.ok).catch(() => false));

  // Nothing without the password
  assert.equal((await fetch(`${base}/api/overview`)).status, 401);
  assert.equal((await fetch(`${base}/api/login`, { method: "POST", body: JSON.stringify({ password: "wrong" }) })).status, 401);
  const login = await fetch(`${base}/api/login`, { method: "POST", body: JSON.stringify({ password: "secret pw" }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const api = async (p, body) => {
    const r = await fetch(base + p, { method: body ? "POST" : "GET", headers: { cookie }, body: body && JSON.stringify(body) });
    return r.headers.get("content-type")?.includes("json") ? { status: r.status, json: await r.json() } : { status: r.status, buf: Buffer.from(await r.arrayBuffer()) };
  };

  // Demo figures to start with
  let st = (await api("/api/status")).json;
  assert.equal(st.source, "demo");
  assert.equal(st.quickChecks, true);
  assert.deepEqual(st.syncTimes, ["11:30", "13:00", "16:00", "19:00"]);
  assert.ok(st.branches.every((b) => b.readAt));

  // One branch for the test, as the stand-in Tally holds it; office hours all day
  assert.equal((await api("/api/settings", { companies: [{ label: "Govindpura", name: COMPANY, groups: ["Amar", "Faizal"] }], readFrom: "2026-10-01", hours: { from: "00:00", to: "23:59" } })).status, 200);

  // Download the connector and run it against the stand-in Tally
  const dl = await api("/api/connector/download", {});
  assert.equal(dl.status, 200);
  fs.writeFileSync(path.join(tmp, "c.zip"), dl.buf);
  execFileSync("unzip", ["-q", path.join(tmp, "c.zip"), "-d", tmp]);
  const dir = path.join(tmp, "citymotors-connector");
  const conf = JSON.parse(fs.readFileSync(path.join(dir, "connector.json"), "utf8"));
  assert.equal(conf.url, base);
  assert.match(conf.key, /^cmk_[0-9a-f]{48}$/);
  assert.ok(fs.existsSync(path.join(dir, "start-connector.bat")) && fs.existsSync(path.join(dir, "tally.js")));
  conf.tally.port = tally.port;
  fs.writeFileSync(path.join(dir, "connector.json"), JSON.stringify(conf));
  // The key is only on the PC; a wrong one is refused
  assert.equal((await fetch(`${base}/api/connector/poll`, { headers: { Authorization: "Bearer cmk_wrong" } })).status, 401);

  let out = "";
  connector = spawn(process.execPath, ["connector.js"], { cwd: dir, env: { ...process.env, CM_TICK_MS: "300", CM_POLL_MS: "500" }, stdio: "pipe" });
  connector.stdout.on("data", (d) => (out += d));
  connector.stderr.on("data", (d) => (out += d));

  // The first update arrives and replaces the demo
  st = await until(async () => {
    const s = (await api("/api/status")).json;
    return s.source === "tally" && s.branches[0].readAt ? s : null;
  });
  assert.equal(st.branches[0].ok, true);
  assert.ok(st.tallyPc.connected && st.tallyPc.lastSeen);
  const ov = (await api("/api/overview?from=2026-11-01&to=2026-11-30")).json;
  const amar = ov.rows.find((r) => r.name === "Amar");
  assert.equal(amar.netSales, 10800);
  assert.equal(amar.receipts, 5000);
  assert.equal(ov.rows.find((r) => r.name === "Faizal").receipts, 3000);
  const party = (await api("/api/party?salesman=" + encodeURIComponent(amar.id) + "&name=" + encodeURIComponent("Sharma Auto & Sons") + "&from=2026-11-01&to=2026-11-30")).json;
  assert.equal(party.closing, 9000);

  // The once-a-minute checks go to Redis, not the database
  await sleep(1500);
  assert.ok(redis.calls.filter((c) => c === "GET").length >= 2);

  // Refresh now: the connector picks it up at its next check and sends again
  const before = st.branches[0].readAt;
  const asked = tally.asked.length;
  const r = (await api("/api/sync", {})).json;
  assert.match(r.message, /within a minute/);
  assert.ok(redis.data.get("cm:refresh"));
  st = await until(async () => {
    const s = (await api("/api/status")).json;
    return s.branches[0].readAt !== before ? s : null;
  });
  assert.ok(tally.asked.length > asked);
  assert.equal(redis.data.get("cm:refresh"), undefined);
  assert.equal(st.tallyPc.refreshRequested, false);
  assert.match(out, /Refresh now, from the portal/);

  // Tally closed: the failure shows on the portal, the last figures stay
  tally.close();
  await api("/api/sync", {});
  st = await until(async () => {
    const s = (await api("/api/status")).json;
    return s.branches[0].ok === false ? s : null;
  });
  assert.match(st.branches[0].error, /not reachable/);
  assert.ok(st.branches[0].readAt);

  // A new download gives a new key: the old connector is refused
  await api("/api/connector/download", {});
  assert.equal((await fetch(`${base}/api/connector/poll`, { headers: { Authorization: `Bearer ${conf.key}` } })).status, 401);
});
