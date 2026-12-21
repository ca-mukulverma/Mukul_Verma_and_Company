// Desk windows in the extension (docs/ACCOUNTS.md): Gudakesa (1.6.0), Mangalnath & Clump (1.7.0), Amrapali (1.8.0) and Advitiya Imaging (1.9.0) windows may
// read, and enter ONE new voucher / ledger for the company they name; nothing is ever changed or deleted, and other
// pages cannot ask. Runs the real background.js with a fake Chrome and a fake Tally (no browser needed).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ORIGIN = "https://app.example";

async function load() {
  const src = (await readFile(path.join(root, "public/tally-extension/background.js"), "utf8")).replace("__APP_ORIGIN__", ORIGIN);
  let listener = null;
  const posted = [];
  const event = () => ({ addListener() {}, removeListener() {} });
  const runtime = new Proxy(
    { id: "ext", onMessage: { addListener: (f) => (listener = f) }, getPlatformInfo: (cb) => cb?.() },
    { get: (o, k) => (k in o ? o[k] : typeof k === "string" && k.startsWith("on") ? event() : undefined) }
  );
  const chrome = {
    runtime,
    alarms: { create() {}, onAlarm: { addListener() {} }, clear() {}, get: (n, cb) => cb?.(null), getAll: (cb) => cb?.([]) },
    storage: { local: { get: async () => ({}), set: async () => undefined, remove: async () => undefined } },
  };
  const fetch = async (url, init) => {
    posted.push(init?.body ?? "");
    return new Response("<RESPONSE><CREATED>1</CREATED></RESPONSE>", { status: 200 });
  };
  const ctx = vm.createContext({ chrome, fetch, Response, TextDecoder, TextEncoder, AbortController, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
  vm.runInContext(src, ctx);
  const ask = (url, message) =>
    new Promise((resolve) => {
      const sync = listener(message, { id: "ext", tab: {}, frameId: 0, url }, resolve);
      if (sync === false) return;
    });
  return { ask, posted };
}

const IMPORT = (company, action = "Create") =>
  `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${company}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><VOUCHER VCHTYPE="Payment" ACTION="${action}"><DATE>20261105</DATE></VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
const EXPORT = "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>X</ID></HEADER></ENVELOPE>";

test("the Mangalnath & Clump window may read Tally", async () => {
  const { ask } = await load();
  const r = await ask(`${ORIGIN}/accounts/mc`, { type: "gk-tally-export", xml: EXPORT, timeoutMs: 20000 });
  assert.equal(r.ok, true, r.error);
});

test("it enters one new voucher for the company it names", async () => {
  const { ask, posted } = await load();
  const r = await ask(`${ORIGIN}/accounts/mc`, { type: "gk-tally-import", xml: IMPORT("SHRI MANGALNATH CONSTRUCTIONS"), company: "SHRI MANGALNATH CONSTRUCTIONS" });
  assert.equal(r.ok, true, r.error);
  assert.equal(posted.length, 1);
});

test("changing a voucher or another company is refused", async () => {
  const { ask, posted } = await load();
  const alter = await ask(`${ORIGIN}/accounts/mc`, { type: "gk-tally-import", xml: IMPORT("SHRI MANGALNATH CONSTRUCTIONS", "Alter"), company: "SHRI MANGALNATH CONSTRUCTIONS" });
  assert.equal(alter.ok, false);
  const other = await ask(`${ORIGIN}/accounts/mc`, { type: "gk-tally-import", xml: IMPORT("CLUMP &amp; COPPICE PRIVATE LIMITED"), company: "SHRI MANGALNATH CONSTRUCTIONS" });
  assert.equal(other.ok, false);
  assert.equal(posted.length, 0);
});

test("other pages of the app cannot ask, the Gudakesa window still can", async () => {
  const { ask } = await load();
  const r = await ask(`${ORIGIN}/dashboard/billing`, { type: "gk-tally-export", xml: EXPORT });
  assert.equal(r.ok, false);
  assert.match(r.error, /desk window/);
  const g = await ask(`${ORIGIN}/accounts/gudakesa`, { type: "gk-tally-export", xml: EXPORT, timeoutMs: 20000 });
  assert.equal(g.ok, true, g.error);
});

// Amrapali Desk (1.8.0, docs/AMRAPALI_DESK.md): the SG Desk engine's messages, from its own window only
const STOCK_ITEM = (company) =>
  `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${company}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE><STOCKITEM NAME="Jewellery" ACTION="Create"><NAME.LIST TYPE="String"><NAME>Jewellery</NAME></NAME.LIST><BASEUNITS>Nos</BASEUNITS></STOCKITEM></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;

test("the Amrapali window may read Tally and enter one voucher or one stock item", async () => {
  const { ask, posted } = await load();
  const r = await ask(`${ORIGIN}/accounts/amrapali`, { type: "sg-tally-export", xml: EXPORT, timeoutMs: 20000 });
  assert.equal(r.ok, true, r.error);
  const v = await ask(`${ORIGIN}/accounts/amrapali`, { type: "sg-tally-import", xml: IMPORT("AMRAPALI JEWELLERS"), company: "AMRAPALI JEWELLERS" });
  assert.equal(v.ok, true, v.error);
  const i = await ask(`${ORIGIN}/accounts/amrapali`, { type: "sg-tally-import", xml: STOCK_ITEM("AMRAPALI JEWELLERS"), company: "AMRAPALI JEWELLERS" });
  assert.equal(i.ok, true, i.error);
  assert.equal(posted.length, 3);
});

test("the Amrapali window cannot write to another company, delete, or use the desk-window messages", async () => {
  const { ask, posted } = await load();
  const other = await ask(`${ORIGIN}/accounts/amrapali`, { type: "sg-tally-import", xml: IMPORT("S.G INDUSTRIAL TRADERS"), company: "AMRAPALI JEWELLERS" });
  assert.equal(other.ok, false);
  const del = await ask(`${ORIGIN}/accounts/amrapali`, { type: "sg-tally-import", xml: IMPORT("AMRAPALI JEWELLERS", "Delete"), company: "AMRAPALI JEWELLERS" });
  assert.equal(del.ok, false);
  const gk = await ask(`${ORIGIN}/accounts/amrapali`, { type: "gk-tally-export", xml: EXPORT });
  assert.equal(gk.ok, false);
  const elsewhere = await ask(`${ORIGIN}/dashboard/billing`, { type: "sg-tally-export", xml: EXPORT });
  assert.equal(elsewhere.ok, false);
  assert.equal(posted.length, 0);
});

test("the Advitiya Imaging window (1.9.0) may read and enter one voucher for its company", async () => {
  const { ask, posted } = await load();
  const r = await ask(`${ORIGIN}/accounts/advitiya`, { type: "gk-tally-export", xml: EXPORT, timeoutMs: 20000 });
  assert.equal(r.ok, true, r.error);
  const co = "ADVITIYA IMAGING AND MEDICAL SYSTEMS P Ltd 2024-2025";
  const i = await ask(`${ORIGIN}/accounts/advitiya`, { type: "gk-tally-import", xml: IMPORT(co), company: "ADVITIYA IMAGING AND MEDICAL SYSTEMS P Ltd 2024-2025" });
  assert.equal(i.ok, true, i.error);
  const alter = await ask(`${ORIGIN}/accounts/advitiya`, { type: "gk-tally-import", xml: IMPORT(co, "Alter"), company: "ADVITIYA IMAGING AND MEDICAL SYSTEMS P Ltd 2024-2025" });
  assert.equal(alter.ok, false);
  assert.equal(posted.length, 2);
});
