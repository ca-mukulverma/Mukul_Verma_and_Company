/* eslint-disable @typescript-eslint/no-explicit-any */
// SG Desk's data in Cloudflare R2, not in the database, so working in SG
// Desk never wakes Neon (docs/SG_DESK.md, docs/NEON_USAGE.md). Every write
// is conditional on the version read (ETag), retried on a clash, so two
// people working at once don't overwrite each other.
import { AsyncLocalStorage } from "node:async_hooks";
import { getServerSession } from "next-auth";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { deskLevel } from "@/lib/accounts/desks";
import { authOptions, getSessionUser } from "@/lib/auth";
import { R2Conflict, deleteObject, r2Configured, readJson, writeJson } from "@/lib/r2";
import { DESK_HEADER, type DeskClient, SG_CLIENT, deskClient } from "./clients";
import { summarize } from "./desk";
import type { Batch, BatchSummary, Bill, LogEntry } from "./types";
import { newId } from "./util";

// One engine, several clients (src/lib/sg-desk/clients.ts): each request names its client in the x-desk header
// and works only in that client's R2 folder (sg-desk/, amrapali-desk/ ...). run() sets the client for the request.
const deskStore = new AsyncLocalStorage<DeskClient>();
export const currentClient = (): DeskClient => deskStore.getStore() ?? SG_CLIENT;
export const prefix = () => currentClient().prefix;
export const key = (name: string) => `${prefix()}${name}`;
export const batchKey = (id: string) => key(`batches/${id}.json`);
export const indexKey = () => key("batches/index.json");
export const mastersKey = () => key("masters.json");

// Documents the pages read and write whole
export const DOCS = ["settings", "profile", "profile_learned", "memory", "sync_info", "existing", "masters_added", "hsn_items"] as const;
export type DocName = (typeof DOCS)[number];

// The client a request is for (the x-desk header; none = SG, as the old pages send none)
export async function requestClient(): Promise<DeskClient> {
  const h = await headers();
  return deskClient(h.get(DESK_HEADER) ?? "sg");
}

// Admin, and the staff Admin allotted that client's desk to (SG: the SG Desk switch; the others: Accounts
// allotment). From the session, so no database read.
export async function sgUser(client?: DeskClient) {
  const desk = client ?? (await requestClient());
  const session = await getServerSession(authOptions);
  const user = getSessionUser(session);
  if (!user) return null;
  if (user.role === "ADMIN") return { ...user, isAdmin: true, desk };
  if (desk.code === "sg" ? session?.user.canUseSgDesk : deskLevel(session?.user, desk.code)) return { ...user, isAdmin: false, desk };
  return null;
}
export type SgUser = NonNullable<Awaited<ReturnType<typeof sgUser>>>;

export const notAllowed = (name = "SG Desk") => NextResponse.json({ error: `${name} is only for the staff Admin allotted it to` }, { status: 403 });
export const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
export const noStorage = () => bad("Document storage (Cloudflare R2) is not set up yet. See docs/COMPLIANCE.md", 503);

export class Refused extends Error {}

// Read, change, write back; again on a clash with someone else's write
export async function update<T>(k: string, dflt: () => T, change: (current: T) => T | Promise<T>): Promise<{ data: T; etag: string }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const got = await readJson<T>(k);
    const next = await change(got ? got.data : dflt());
    try {
      const etag = await writeJson(k, next, got ? got.etag : null);
      return { data: next, etag };
    } catch (error) {
      if (!(error instanceof R2Conflict)) throw error;
      await new Promise((r) => setTimeout(r, 120 + Math.random() * 300 * (attempt + 1)));
    }
  }
  throw new Refused("Too many people changed this at the same moment. Try again.");
}

export async function readIndex(): Promise<BatchSummary[]> {
  return (await readJson<BatchSummary[]>(indexKey()))?.data ?? [];
}

async function putSummary(batch: Batch | null, id: string) {
  await update<BatchSummary[]>(indexKey(), () => [], (list) => {
    const rest = list.filter((b) => b.id !== id);
    return batch ? [...rest, summarize(batch)].sort((a, b) => b.created_at - a.created_at) : rest;
  });
}

export async function createBatch(user: SgUser, input: { kind: "credit" | "cash"; filename: string; file: string; info: any; bills: any[] }) {
  const id = newId();
  const batch: Batch = {
    id,
    kind: input.kind,
    filename: input.filename,
    file: input.file,
    created_at: Date.now(),
    created_by: user.name,
    info: input.info ?? {},
    bills: [],
    next_seq: 0,
  };
  addBills(batch, input.bills);
  await writeJson(batchKey(id), batch, null);
  await putSummary(batch, id);
  return batch;
}

function addBills(batch: Batch, bills: any[]) {
  const added: Bill[] = [];
  for (const b of bills) {
    const bill = { ...b, id: `${batch.id}.${batch.next_seq}`, batch_id: batch.id, seq: batch.next_seq, kind: batch.kind } as Bill;
    batch.next_seq++;
    batch.bills.push(bill);
    added.push(bill);
  }
  return added;
}

export type BatchOp =
  | { op: "save"; bills: Bill[] }
  | { op: "add"; bills: any[] }
  | { op: "remove"; ids: string[] }
  | { op: "info"; info: Record<string, any> }
  | { op: "claim"; id: string }
  | { op: "release"; id: string };

const CLAIM_MS = 4 * 60_000;

// Applies the changes; returns the bills changed and the file's line in the list
export async function patchBatch(user: SgUser, id: string, ops: BatchOp[]) {
  let changed: Bill[] = [];
  let info: Record<string, any> = {};
  const { data } = await update<Batch | null>(
    batchKey(id),
    () => null,
    (batch) => {
      if (!batch) throw new Refused("This file is no longer there (deleted by someone?). Reload the page.");
      changed = [];
      const byId = new Map(batch.bills.map((b, i) => [b.id, i]));
      for (const o of ops) {
        if (o.op === "save") {
          for (const nb of o.bills) {
            const i = byId.get(nb.id);
            if (i === undefined) throw new Refused("A bill is no longer in this file. Reload the page.");
            const old = batch.bills[i];
            // Never lose 'entered in Tally' through an old copy of the bill
            if (old.posted && !nb.posted && !nb.reentry) throw new Refused(`Bill ${old.bill_no} was entered in Tally meanwhile (by ${old.post_result?.sales?.by || "someone"}). Reload the page.`);
            if (old.post_result?.sales?.ok && !nb.post_result?.sales?.ok) throw new Refused(`Bill ${old.bill_no} was entered in Tally meanwhile. Reload the page.`);
            const bill = { ...nb, batch_id: batch.id, kind: batch.kind, updated_by: user.name, updated_at: Date.now() } as Bill;
            batch.bills[i] = bill;
            changed.push(bill);
          }
        } else if (o.op === "add") {
          changed.push(...addBills(batch, o.bills));
          delete batch.info.month;
        } else if (o.op === "remove") {
          for (const rid of o.ids) {
            const b = batch.bills.find((x) => x.id === rid);
            if (b?.posted || b?.post_result?.sales?.ok) throw new Refused("Already entered in Tally - cannot delete.");
          }
          batch.bills = batch.bills.filter((b) => !o.ids.includes(b.id));
        } else if (o.op === "info") {
          batch.info = { ...batch.info, ...o.info };
        } else if (o.op === "claim" || o.op === "release") {
          const i = byId.get(o.id);
          if (i === undefined) throw new Refused("Bill not found. Reload the page.");
          const b = { ...batch.bills[i] };
          if (o.op === "claim") {
            if (b.posted) throw new Refused(`Bill ${b.bill_no} is already entered in Tally (by ${b.post_result?.sales?.by || "someone"}).`);
            if (b.posting && b.posting.by !== user.name && Date.now() - b.posting.at < CLAIM_MS) throw new Refused(`${b.posting.by} is entering bill ${b.bill_no} in Tally right now.`);
            b.posting = { by: user.name, at: Date.now() };
          } else b.posting = null;
          batch.bills[i] = b;
          changed.push(b);
        }
      }
      info = batch.info;
      return batch;
    }
  );
  await putSummary(data, id);
  return { bills: changed, info, summary: summarize(data!) };
}

export async function deleteBatch(id: string) {
  const got = await readJson<Batch>(batchKey(id));
  if (!got) return;
  if (got.data.bills.some((b) => b.posted || b.post_result?.sales?.ok)) throw new Refused("Some bills of this file are already in Tally. The file is kept so the record stays.");
  await deleteObject(batchKey(id));
  for (const f of [got.data.file, got.data.info?.hsn_file]) if (f && String(f).startsWith(`${prefix()}files/`)) await deleteObject(f).catch(() => undefined);
  await putSummary(null, id);
}

// ── the log of what was sent to Tally ──────────────────────────────────────

const logKey = (month: string) => key(`log/${month}.json`);

export async function appendLog(user: SgUser, entries: Omit<LogEntry, "by" | "ts">[]) {
  const month = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
  const now = Date.now();
  await update<LogEntry[]>(logKey(month), () => [], (list) => [
    ...list,
    ...entries.map((e) => ({ ...e, ts: now, by: user.name, message: String(e.message ?? "").slice(0, 1500), response: String(e.response ?? "").slice(0, 1500) })),
  ]);
}

export async function readLog(month: string): Promise<LogEntry[]> {
  return (await readJson<LogEntry[]>(logKey(month)))?.data ?? [];
}

// Runs a route for an allowed person, in that person's client's data, with plain-words errors
export async function run(fn: (user: SgUser) => Promise<NextResponse>): Promise<NextResponse> {
  const desk = await requestClient();
  const user = await sgUser(desk);
  if (!user) return notAllowed(`${desk.short} Desk`);
  if (!r2Configured()) return noStorage();
  return deskStore.run(desk, async () => {
    try {
      return await fn(user);
    } catch (error) {
      if (error instanceof Refused) return bad(error.message, 409);
      console.error(`${desk.short} Desk:`, error);
      return bad("Could not save. Try again.", 500);
    }
  });
}
