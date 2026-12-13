"use client";

// The Gudakesa Desk window's link to its engine (public/accounts/gudakesa/gk-worker.mjs,
// the desktop app's Python code, docs/ACCOUNTS.md). The worker asks this page for
// Tally (the MV Company Tally extension listens to pages only) and for OCR.
import { askTallyExtension, tallyStatus } from "@/components/billing/tally-extension";

export type Progress = (text: string) => void;

interface Done {
  type: "done";
  id: number;
  ok: boolean;
  value: unknown;
}

const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, "&");

export class GkEngine {
  private worker: Worker;
  private seq = 0;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  onProgress: Progress = () => undefined;
  // files the last call made or changed (paths under the data folder)
  lastFiles: string[] = [];

  // The Gudakesa engine by default; another desk passes its own worker (Mangalnath & Clump: /accounts/mc/mc-worker.mjs)
  constructor(workerUrl = "/accounts/gudakesa/gk-worker.mjs") {
    this.worker = new Worker(workerUrl, { type: "module" });
    this.worker.onmessage = (e) => this.message(e.data);
    this.worker.onerror = (e) => {
      for (const w of this.waiting.values()) w.reject(new Error(e.message || "The engine stopped"));
      this.waiting.clear();
    };
  }

  private send<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  private async message(m: { type: string; id?: number; text?: string; kind?: string; payload?: Record<string, unknown> } & Partial<Omit<Done, "type">>) {
    if (m.type === "progress") return this.onProgress(m.text ?? "");
    if (m.type === "done" && m.id) {
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (!w) return;
      if (m.ok) w.resolve(m.value);
      else w.reject(new Error(String(m.value)));
      return;
    }
    if (m.type === "ask" && m.id) {
      let value: unknown;
      try {
        value = await this.answer(m.kind ?? "", m.payload ?? {});
      } catch (error) {
        value = { ok: false, error: String((error as Error)?.message ?? error) };
      }
      this.worker.postMessage({ type: "answer", id: m.id, value });
    }
  }

  private async answer(kind: string, p: Record<string, unknown>) {
    if (kind === "tally-up") {
      const r = await tallyStatus();
      return { ok: !!r.ok, error: r.error };
    }
    if (kind === "tally") {
      const xml = String(p.xml ?? "");
      if (xml.includes("<TALLYREQUEST>Import Data</TALLYREQUEST>")) {
        const company = unescapeXml(/<SVCURRENTCOMPANY>([^<]*)<\/SVCURRENTCOMPANY>/.exec(xml)?.[1] ?? "");
        return askTallyExtension<{ text?: string }>({ type: "gk-tally-import", xml, company }, 180_000);
      }
      const timeoutMs = Math.min(Number(p.timeout) || 300_000, 900_000);
      return askTallyExtension<{ text?: string }>({ type: "gk-tally-export", xml, timeoutMs }, timeoutMs + 15_000);
    }
    if (kind === "ocr") {
      const { ocr } = await import("./ocr");
      return ocr(p as { kind: string; data: string; page: number; password: string; scale: number });
    }
    return { ok: false, error: `unknown request ${kind}` };
  }

  start(site: string, user: { login: string; name: string; role: string }) {
    return this.send<{ ok: boolean; version: string; company: string } & Record<string, unknown>>({ type: "start", site, user });
  }

  // One engine function: call("services.post_invoices", [[["orders", 3]]])
  async call<T = unknown>(name: string, args: unknown[] = [], kwargs: Record<string, unknown> = {}): Promise<T> {
    const r = await this.send<{ value: T; files: string[] }>({ type: "call", name, args, kwargs });
    this.lastFiles = r.files ?? [];
    return r.value;
  }

  q<T = Record<string, unknown>>(sql: string, args: unknown[] = []) {
    return this.send<T[]>({ type: "q", sql, args });
  }

  one<T = Record<string, unknown>>(sql: string, args: unknown[] = []) {
    return this.q<T>(sql, args).then((r) => r[0] ?? null);
  }

  // Someone else saved since: load their copy
  refresh() {
    return this.send<boolean>({ type: "refresh" });
  }

  // A file the person chose: into the data folder (e.g. "bank_files/hdfc.pdf"); returns the path for the engine
  async putFile(rel: string, file: File | Blob) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return this.send<string>({ type: "put-file", rel, bytes }, [bytes.buffer]);
  }

  async getFile(path: string): Promise<Uint8Array | null> {
    return this.send<Uint8Array | null>({ type: "get-file", path });
  }
}
