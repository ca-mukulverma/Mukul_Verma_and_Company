/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

// SG's Tally company folder (e.g. C:\Users\Public\TallyPrime\data\10000) on
// the Tally PC, chosen once in Chrome and remembered there (IndexedDB keeps
// the folder handle; Chrome asks again for permission after a restart). Its
// files are zipped in the browser for the month pack.
import { DeskError } from "@/lib/sg-desk/desk";

const DB = "sg-desk";
const STORE = "handles";
const KEY = "tally-folder";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

export const canPickFolder = () => typeof window !== "undefined" && "showDirectoryPicker" in window;

export async function rememberedFolder(): Promise<string | null> {
  if (!canPickFolder()) return null;
  const h = await idb<any>("readonly", (s) => s.get(KEY)).catch(() => null);
  return h?.name ?? null;
}

// The remembered folder (permission asked again if needed), or a new choice.
// Must run from a click.
export async function tallyFolder(pick = false): Promise<any> {
  if (!canPickFolder()) throw new DeskError("This browser cannot open a folder. Use Chrome or Edge on the Tally PC, or choose a ready zip file.");
  let h: any = pick ? null : await idb<any>("readonly", (s) => s.get(KEY)).catch(() => null);
  if (h) {
    const ok = (await h.queryPermission({ mode: "read" })) === "granted" || (await h.requestPermission({ mode: "read" })) === "granted";
    if (!ok) h = null;
  }
  if (!h) {
    try {
      h = await (window as any).showDirectoryPicker({ id: "sg-tally-data", mode: "read" });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw new DeskError("No folder chosen.");
      throw new DeskError(`Chrome would not open that folder (${(e as Error).message}). If Tally's data is under Program Files, copy the company folder elsewhere, or make a zip and choose it with 'Choose a ready file'.`);
    }
    await idb("readwrite", (s) => s.put(h, KEY));
  }
  return h;
}

async function* walk(dir: any, path = ""): AsyncGenerator<[string, any]> {
  for await (const [name, entry] of dir.entries()) {
    if (entry.kind === "directory") yield* walk(entry, `${path}${name}/`);
    else yield [`${path}${name}`, entry];
  }
}

export async function zipFolder(dir: any, progress: (m: string) => void): Promise<Blob> {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const root = zip.folder(dir.name)!;
  let n = 0,
    bytes = 0;
  for await (const [path, entry] of walk(dir)) {
    let file: File;
    try {
      file = await entry.getFile();
    } catch (e) {
      throw new DeskError(`Could not read ${path} (${(e as Error).name}). Tally may be using it: close the company in Tally (or close Tally), then try again.`);
    }
    // the copy is read now, so a file Tally changes meanwhile cannot break the zip
    root.file(path, await file.arrayBuffer(), { date: new Date(file.lastModified) });
    n++;
    bytes += file.size;
    if (n % 10 === 0) progress(`Reading Tally data: ${n} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
  }
  if (!n) throw new DeskError(`The folder '${dir.name}' is empty. Choose the Tally company's own folder (the one with the company number, e.g. 10000).`);
  if (!Object.keys(zip.files).some((f) => /\.(1800|900|tsf)$/i.test(f) || /company/i.test(f)))
    progress(`Note: '${dir.name}' does not look like a Tally company folder; zipping it anyway`);
  return zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } }, (m) => progress(`Zipping Tally data: ${Math.round(m.percent)}%`));
}
