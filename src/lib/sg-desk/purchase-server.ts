/* eslint-disable @typescript-eslint/no-explicit-any */
// SG's purchase bills in Cloudflare R2 (docs/SG_DESK.md "Purchase bills"),
// next to the sales: sg-desk/purchase/... Same rules as the sales files:
// every write conditional on the version read, a bill held for 4 minutes
// while it is being entered, a bill in Tally never un-marked or deleted.
import { deleteObject, readJson, writeJson } from "@/lib/r2";
import { type PBatch, type PBatchSummary, type PBill, type RecoRecord, emptyRecord, summarizePurchase } from "./purchase";
import { Refused, type SgUser, key, update } from "./server";
import { newId } from "./util";

export const P = (name: string) => key(`purchase/${name}`);
export const pIndexKey = () => P("index.json");
export const pBatchKey = (id: string) => P(`batches/${id}.json`);
export const patternKey = () => P("pattern.json");
export const recordKey = () => P("reco.json");
export const twoBKey = (month: string) => P(`gstr2b/${month}.json`);

export async function readPIndex(): Promise<PBatchSummary[]> {
  return (await readJson<PBatchSummary[]>(pIndexKey()))?.data ?? [];
}

async function putSummary(batch: PBatch | null, id: string) {
  await update<PBatchSummary[]>(pIndexKey(), () => [], (list) => {
    const rest = list.filter((b) => b.id !== id);
    return batch ? [...rest, summarizePurchase(batch)].sort((a, b) => b.created_at - a.created_at) : rest;
  });
}

function addBills(batch: PBatch, bills: any[]) {
  const out: PBill[] = [];
  for (const b of bills) {
    const bill = { ...b, id: `${batch.id}.${batch.next_seq}`, batch_id: batch.id, seq: batch.next_seq } as PBill;
    batch.next_seq++;
    batch.bills.push(bill);
    out.push(bill);
  }
  return out;
}

export async function createPBatch(user: SgUser, input: { filename: string; file: string; info: any }) {
  const id = newId();
  const batch: PBatch = { id, filename: input.filename, file: input.file, created_at: Date.now(), created_by: user.name, info: input.info ?? {}, bills: [], next_seq: 0 };
  await writeJson(pBatchKey(id), batch, null);
  await putSummary(batch, id);
  return batch;
}

export type POp =
  | { op: "save"; bills: PBill[] }
  | { op: "add"; bills: any[] }
  | { op: "remove"; ids: string[] }
  | { op: "info"; info: Record<string, any> }
  | { op: "claim"; id: string }
  | { op: "release"; id: string };

const CLAIM_MS = 4 * 60_000;

export async function patchPBatch(user: SgUser, id: string, ops: POp[]) {
  let changed: PBill[] = [];
  let info: Record<string, any> = {};
  const { data } = await update<PBatch | null>(
    pBatchKey(id),
    () => null,
    (batch) => {
      if (!batch) throw new Refused("This file is no longer there (deleted by someone?). Reload the page.");
      changed = [];
      const idx = () => new Map(batch.bills.map((b, i) => [b.id, i]));
      for (const o of ops) {
        if (o.op === "save") {
          const byId = idx();
          for (const nb of o.bills) {
            const i = byId.get(nb.id);
            if (i === undefined) throw new Refused("A bill is no longer in this file. Reload the page.");
            const old = batch.bills[i];
            if (old.posted && !nb.posted) throw new Refused(`Bill ${old.invoice_no} was entered in Tally meanwhile (by ${old.post_result?.by || "someone"}). Reload the page.`);
            const bill = { ...nb, batch_id: batch.id, updated_by: user.name, updated_at: Date.now() } as PBill;
            batch.bills[i] = bill;
            changed.push(bill);
          }
        } else if (o.op === "add") changed.push(...addBills(batch, o.bills));
        else if (o.op === "remove") {
          for (const rid of o.ids) if (batch.bills.find((x) => x.id === rid)?.posted) throw new Refused("Already entered in Tally - cannot delete.");
          batch.bills = batch.bills.filter((b) => !o.ids.includes(b.id));
        } else if (o.op === "info") batch.info = { ...batch.info, ...o.info };
        else {
          const i = idx().get(o.id);
          if (i === undefined) throw new Refused("Bill not found. Reload the page.");
          const b = { ...batch.bills[i] };
          if (o.op === "claim") {
            if (b.posted) throw new Refused(`Bill ${b.invoice_no} is already entered in Tally (by ${b.post_result?.by || "someone"}).`);
            if (b.posting && b.posting.by !== user.name && Date.now() - b.posting.at < CLAIM_MS) throw new Refused(`${b.posting.by} is entering bill ${b.invoice_no} in Tally right now.`);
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
  return { bills: changed, info, summary: summarizePurchase(data!) };
}

export async function deletePBatch(id: string) {
  const got = await readJson<PBatch>(pBatchKey(id));
  if (!got) return;
  if (got.data.bills.some((b) => b.posted)) throw new Refused("Some bills of this file are already in Tally. The file is kept so the record stays.");
  await deleteObject(pBatchKey(id));
  if (got.data.file?.startsWith(key("files/"))) await deleteObject(got.data.file).catch(() => undefined);
  await putSummary(null, id);
}

export async function readRecord(): Promise<RecoRecord> {
  return (await readJson<RecoRecord>(recordKey()))?.data ?? emptyRecord();
}
