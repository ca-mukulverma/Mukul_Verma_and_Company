// The Windows Audit Agent's side of the website (plan B-2, B-2a, B-9, B-12). The agent runs on every PC at the
// client's office. Once an hour (sooner on "Check now", askPcs below) each copy says whether Tally is open there and which companies are loaded
// (heartbeat). Only one PC pulls a company at a time: it asks for a short lock first. Kept in Redis, not Neon.
import { getUrl, putObject, readJson } from "@/lib/r2";
import { K } from "./server";
import { redis } from "@/lib/redis";
import { prisma } from "@/lib/prisma";
import { compareVersions, latestFor } from "@/lib/desk-updates";
import type { AgentHealth } from "./report";

const PC = (code: string) => `audit:pc:${code}`; // hash: pc -> JSON
// "pull": reading Tally; "files": reading the shared folder (any PC that can see it; one at a time)
const LOCK = (code: string, what = "pull") => (what === "files" ? `audit:fileslock:${code}` : `audit:lock:${code}`);
const APPROVED = (code: string) => `audit:update:${code}`;
const VERSIONS = (code: string) => `audit:ver:${code}`;
const DAY = 86400;
export const LOCK_SECONDS = 300;

export interface Heartbeat {
  pc: string;
  version: string;
  tally: boolean;
  port?: number;
  companies: string[]; // companies loaded in Tally on that PC
  dataPath?: string; // Tally's data folder as that PC sees it
  queue?: number; // uploads waiting on that PC
  error?: string;
  folder?: { path: string; ok: boolean; error?: string } | null; // the shared documents folder as this PC sees it
  lastUpdate?: { to: string; at: string; error?: string } | null; // the last update this PC tried
}

export const PC_RE = /^[A-Za-z0-9 ._()-]{1,60}$/;

export async function heartbeat(code: string, hb: Heartbeat) {
  const seen = new Date().toISOString();
  try {
    await redis.hset(PC(code), hb.pc, JSON.stringify({ ...hb, seen }));
    await redis.expire(PC(code), 60 * DAY);
  } catch {
    /* Redis down: the heartbeat is only for the health screen */
  }
}

export async function pcs(code: string): Promise<(Heartbeat & { seen: string })[]> {
  try {
    const all = await redis.hgetall(PC(code));
    return Object.values(all).map((v) => JSON.parse(v)).sort((a, b) => String(b.seen).localeCompare(String(a.seen)));
  } catch {
    return [];
  }
}

/**
 * The pull lock for a company: granted when nobody holds it, or when this PC already holds it (renewed).
 * If the PC holding it shuts down mid-pull, the lock runs out after LOCK_SECONDS and another PC carries on.
 */
export async function takeLock(code: string, pc: string, what = "pull"): Promise<{ granted: boolean; holder: string | null }> {
  try {
    const ok = await redis.set(LOCK(code, what), pc, "EX", LOCK_SECONDS, "NX");
    if (ok) return { granted: true, holder: pc };
    const holder = await redis.get(LOCK(code, what));
    if (holder === pc) {
      await redis.expire(LOCK(code, what), LOCK_SECONDS);
      return { granted: true, holder: pc };
    }
    return { granted: false, holder };
  } catch {
    // Without Redis there is no lock: allow the pull (vouchers are stored by GUID, so a double pull does no harm)
    return { granted: true, holder: null };
  }
}

export async function releaseLock(code: string, pc: string, what = "pull") {
  try {
    const holder = await redis.get(LOCK(code, what));
    if (holder === pc) await redis.del(LOCK(code, what));
  } catch {
    /* runs out by itself */
  }
}

/** Health for the screens and the 15-day report. A PC whose Tally opens a different data folder is flagged (B-13). */
export async function health(code: string, lastPull: string | null, lastPullPc?: string): Promise<AgentHealth & { folderWarning: string | null }> {
  const list = await pcs(code);
  const paths = [...new Set(list.filter((p) => p.tally && p.dataPath).map((p) => p.dataPath!.toLowerCase().replace(/[\\/]+$/, "")))];
  return {
    pcs: list.map((p) => ({ pc: p.pc, seen: p.seen, tally: p.tally, companies: p.companies, dataPath: p.dataPath, version: p.version, error: p.error, folder: p.folder ?? null, lastUpdate: p.lastUpdate ?? null })),
    lastPull,
    lastPullPc,
    folderWarning: paths.length > 1 ? `Tally on different PCs opens different data folders: ${paths.join(" / ")}. All PCs should open the one shared folder.` : null,
  };
}

// ------------------------------------------------------------------ updates (no copying anything onto the PCs)

import { updateFor, type Latest } from "./auto-rules";

export { updateFor, type Latest };

export async function latestAgent(code: string): Promise<Latest | null> {
  const l = (await latestFor(code, "AUDIT_DESK")) as Partial<Latest>;
  return l.version ? (l as Latest) : null;
}

export async function approvedVersion(code: string) {
  try { return await redis.get(APPROVED(code)); } catch { return null; }
}

/** MVC staff pressed "Update now" (client set to "ask"): every PC installs this version at its next heartbeat. */
export async function approveUpdate(code: string, version: string) {
  await redis.set(APPROVED(code), version, "EX", 14 * DAY);
}

/**
 * Control Centre shows one version per client (DeskClient.appVersion): the oldest one among its PCs, so a PC that
 * did not update shows up. Written to Neon only when it changes (Redis remembers the last one).
 */
export async function syncClientVersion(code: string) {
  try {
    const list = (await pcs(code)).filter((p) => p.version && Date.now() - Date.parse(p.seen) < 7 * DAY * 1000);
    if (!list.length) return;
    const oldest = list.map((p) => p.version).sort(compareVersions)[0];
    if ((await redis.get(VERSIONS(code))) === oldest) return;
    await prisma.deskClient.update({ where: { code }, data: { appVersion: oldest } });
    await redis.set(VERSIONS(code), oldest, "EX", 30 * DAY);
  } catch {
    /* only for the Control Centre list */
  }
}

// ─── "Check now" from the desk ──────────────────────────────────────────────────────────────────────────────────
// The PCs talk to the website once an hour. To make one act sooner, the desk writes a small file in R2 (K.ask) that
// every PC reads every 3 minutes through a link it got at its last contact: straight from R2, so the website, Redis
// and Neon are not touched in between. A newer `at` starts a round on each PC: contact, pull if Tally has the company
// open, documents, then the checks (`changed` with asked: true), and an approved update.

export type Ask = { at: string; by: string; why: "check" | "update" };
const ASK_LINK_SECONDS = 3 * 3600; // longer than the hour between contacts, so a PC is never left without a link

export async function askPcs(code: string, by: string, why: Ask["why"]): Promise<Ask> {
  const ask: Ask = { at: new Date().toISOString(), by, why };
  await putObject(K.ask(code), Buffer.from(JSON.stringify(ask)), "application/json");
  try { await redis.set(`audit:pullnow:${code}`, ask.at, "EX", 7200); } catch { /* the PCs still come; only the pull waits */ }
  return ask;
}

export async function lastAsk(code: string): Promise<Ask | null> {
  return readJson<Ask>(K.ask(code)).then((r) => r?.data ?? null, () => null);
}

export const askLink = (code: string) => getUrl(K.ask(code), ASK_LINK_SECONDS);
