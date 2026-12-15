// Test stand-in for src/components/accounts/gudakesa/engine.ts in the Mangalnath & Clump window: the screens talk
// to the real engine running in Node (tests/accounts/mc-window-ui.mjs) over HTTP instead of the browser worker.
export type Progress = (text: string) => void;

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", body: JSON.stringify(body) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error);
  return j.value as T;
}

export class GkEngine {
  onProgress: Progress = () => undefined;
  lastFiles: string[] = [];
  constructor(_worker?: string) {}
  start() {
    return post<Record<string, unknown>>("/t/state", {});
  }
  async call<T = unknown>(name: string, args: unknown[] = [], kwargs: Record<string, unknown> = {}): Promise<T> {
    const r = await post<{ value: T; files: string[] }>("/t/call", { name, args, kwargs });
    this.lastFiles = r.files ?? [];
    return r.value;
  }
  refresh() {
    return Promise.resolve(false);
  }
  async putFile(rel: string, file: File | Blob) {
    const b = new Uint8Array(await file.arrayBuffer());
    let s = "";
    for (const x of b) s += String.fromCharCode(x);
    return post<string>("/t/put", { rel, b64: btoa(s) });
  }
  async getFile(path: string): Promise<Uint8Array | null> {
    const b64 = await post<string | null>("/t/get", { path });
    if (!b64) return null;
    const s = atob(b64);
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  }
}
