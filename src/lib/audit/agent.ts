// The Windows Audit Agent's side of the website (plan B-2, B-2a, B-9, B-12). The agent runs on every PC at the
// client's office. Every few minutes each copy says whether Tally is open there and which companies are loaded
// (heartbeat). Only one PC pulls a company at a time: it asks for a short lock first. Kept in Redis, not Neon.
import { redis } from "@/lib/redis";
import type { AgentHealth } from "./report";

const PC = (code: string) => `audit:pc:${code}`; // hash: pc -> JSON
const LOCK = (code: string) => `audit:lock:${code}`;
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
export async function takeLock(code: string, pc: string): Promise<{ granted: boolean; holder: string | null }> {
  try {
    const ok = await redis.set(LOCK(code), pc, "EX", LOCK_SECONDS, "NX");
    if (ok) return { granted: true, holder: pc };
    const holder = await redis.get(LOCK(code));
    if (holder === pc) {
      await redis.expire(LOCK(code), LOCK_SECONDS);
      return { granted: true, holder: pc };
    }
    return { granted: false, holder };
  } catch {
    // Without Redis there is no lock: allow the pull (vouchers are stored by GUID, so a double pull does no harm)
    return { granted: true, holder: null };
  }
}

export async function releaseLock(code: string, pc: string) {
  try {
    const holder = await redis.get(LOCK(code));
    if (holder === pc) await redis.del(LOCK(code));
  } catch {
    /* runs out by itself */
  }
}

/** Health for the screens and the 15-day report. A PC whose Tally opens a different data folder is flagged (B-13). */
export async function health(code: string, lastPull: string | null, lastPullPc?: string): Promise<AgentHealth & { folderWarning: string | null }> {
  const list = await pcs(code);
  const paths = [...new Set(list.filter((p) => p.tally && p.dataPath).map((p) => p.dataPath!.toLowerCase().replace(/[\\/]+$/, "")))];
  return {
    pcs: list.map((p) => ({ pc: p.pc, seen: p.seen, tally: p.tally, companies: p.companies, dataPath: p.dataPath, version: p.version, error: p.error })),
    lastPull,
    lastPullPc,
    folderWarning: paths.length > 1 ? `Tally on different PCs opens different data folders: ${paths.join(" / ")}. All PCs should open the one shared folder.` : null,
  };
}
