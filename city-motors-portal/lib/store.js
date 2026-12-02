// Everything the portal keeps is in JSON files under data/ (next to this app).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.CM_DATA_DIR || path.join(here, "..", "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const file = (name) => path.join(DATA_DIR, name);

export function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file(name), "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(name, value) {
  const tmp = file(`${name}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file(name));
}

export const DEFAULT_SETTINGS = {
  // "demo": made-up figures to show the portal; "tally": read from TallyPrime
  source: "demo",
  tally: { host: "localhost", port: 9000 },
  companies: [
    { id: "govindpura", label: "Govindpura", name: "City Motors Govindpura 2023", groups: ["Amar", "Faizal", "Rohit", "Ziyab"] },
    { id: "gwalior", label: "Gwalior", name: "City Motors Gwalior", groups: ["AMIT", "JITENDRA", "MANOJ", "ROHIT"] },
  ],
  readFrom: "2025-04-01", // vouchers are read from this day
  syncTimes: ["10:30", "13:30", "16:30", "19:30"],
  salesBasis: "gross", // "gross": bill value with GST; "taxable": value before GST
  password: "", // when set, the portal asks for it
};

export function getSettings() {
  const saved = readJson("settings.json", {});
  return { ...DEFAULT_SETTINGS, ...saved, tally: { ...DEFAULT_SETTINGS.tally, ...(saved.tally ?? {}) } };
}

export function saveSettings(next) {
  writeJson("settings.json", next);
}

export const snapshotName = (source, companyId) => `snapshot-${source}-${companyId}.json`;
export const getSnapshot = (source, companyId) => readJson(snapshotName(source, companyId), null);
export const saveSnapshot = (source, companyId, snap) => writeJson(snapshotName(source, companyId), snap);

export const getTargets = (source) => readJson(`targets-${source}.json`, {});
export const saveTargets = (source, t) => writeJson(`targets-${source}.json`, t);

export const getSyncStatus = () => readJson("sync-status.json", {});
export const saveSyncStatus = (s) => writeJson("sync-status.json", s);
