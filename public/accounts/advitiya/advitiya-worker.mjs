// Advitiya Imaging Desk window: runs the engine (../mc/mc-runtime.mjs, client pack "advitiya") off the screen's thread,
// so the window never freezes while the engine works (docs/ACCOUNTS.md).
// Talks to the window by messages; Tally and OCR are done by the window
// (the Tally extension listens to the page, not to workers).
import { McRuntime, PYODIDE_VERSION } from "../mc/mc-runtime.mjs";

const CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const API = "/api/accounts/advitiya/";
let rt = null;
let seq = 0;
const waiting = new Map();

function askPage(kind, payload) {
  return new Promise((resolve) => {
    const id = ++seq;
    waiting.set(id, resolve);
    postMessage({ type: "ask", id, kind, payload });
  });
}

async function api(path, init = {}) {
  return fetch(API + path, { credentials: "same-origin", cache: "no-store", ...init });
}

async function errorOf(r) {
  try {
    return (await r.json()).error || `answered ${r.status}`;
  } catch {
    return `answered ${r.status}`;
  }
}

const adapters = {
  loadPyodide: async (opts) => (await import(/* webpackIgnore: true */ CDN + "pyodide.mjs")).loadPyodide(opts),
  fetchBytes: async (what) => {
    const r = await api(what);
    if (!r.ok) throw new Error(`Could not load the ${what}: ${await errorOf(r)}`);
    return new Uint8Array(await r.arrayBuffer());
  },
  db: {
    async get(have) {
      const r = await api("db", { headers: have ? { "X-Have-Etag": have } : {} });
      if (r.status === 404) return { status: 404 };
      if (r.status === 304) return { status: 304 };
      if (!r.ok) throw new Error(`Could not read the data: ${await errorOf(r)}`);
      return { status: 200, bytes: new Uint8Array(await r.arrayBuffer()), etag: r.headers.get("X-Etag") };
    },
    async put(bytes, base) {
      const r = await api("db", { method: "PUT", body: bytes, headers: { "X-Base-Etag": base || "none", "Content-Type": "application/gzip" } });
      if (r.status === 409) return { conflict: true };
      if (!r.ok) return { error: await errorOf(r) };
      const d = await r.json();
      return { ok: true, etag: d.etag };
    },
  },
  files: {
    async list() {
      const r = await api("files");
      if (!r.ok) throw new Error(`Could not list the files: ${await errorOf(r)}`);
      return (await r.json()).files.map((f) => f.path);
    },
    async get(path) {
      const r = await api("files?path=" + encodeURIComponent(path));
      return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
    },
    async put(path, bytes) {
      const r = await api("files?path=" + encodeURIComponent(path), { method: "PUT", body: bytes });
      if (!r.ok) throw new Error(`Could not save ${path}: ${await errorOf(r)}`);
    },
  },
  tallyUp: () => askPage("tally-up", {}),
  tally: (xml, timeout) => askPage("tally", { xml, timeout }),
  ocr: (p) => askPage("ocr", p),
  progress: (text) => postMessage({ type: "progress", text }),
  http: async (p) => {
    const headers = { ...(p.headers || {}) };
    let body;
    if (p.files && p.files.length) {
      body = new FormData();
      for (const f of p.files) body.append(f.field, new Blob([b64dec(f.data)], { type: f.type }), f.name);
    } else if (p.body) body = b64dec(p.body);
    const own = new URL(p.url, self.location.origin);
    const same = own.origin === self.location.origin;
    // the engine has the portal's address in Settings: always this portal
    const target = same || /mvcompany\.vercel\.app$/.test(own.hostname) ? own.pathname + own.search : p.url;
    let r;
    try {
      r = await fetch(target, { method: p.method, headers, body, credentials: "same-origin" });
    } catch (e) {
      if (same) return { error: String(e?.message ?? e) };
      // a storage link the browser may not read directly: through the portal
      r = await api("fetch?u=" + encodeURIComponent(p.url));
    }
    const bytes = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, body: b64enc(bytes), headers: { "content-type": r.headers.get("content-type") || "" } };
  },
};

function b64enc(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64dec(t) {
  const s = atob(t || "");
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const reply = (id, ok, value) => postMessage({ type: "done", id, ok, value: ok ? value : String(value?.message ?? value) });

self.onmessage = async (e) => {
  const m = e.data || {};
  if (m.type === "answer") {
    const resolve = waiting.get(m.id);
    waiting.delete(m.id);
    resolve?.(m.value);
    return;
  }
  try {
    switch (m.type) {
      case "start":
        rt = new McRuntime(adapters, { pack: "advitiya", label: "Advitiya Imaging" });
        return reply(m.id, true, await rt.start({ site: m.site, user: m.user, indexURL: CDN }));
      case "call":
        return reply(m.id, true, await rt.call(m.name, m.args, m.kwargs));
      case "q":
        return reply(m.id, true, await rt.q(m.sql, m.args));
      case "refresh":
        return reply(m.id, true, await rt.refresh());
      case "put-file":
        return reply(m.id, true, await rt.putFile(m.rel, m.bytes));
      case "get-file":
        return reply(m.id, true, await rt.getFile(m.path));
      default:
        return reply(m.id, false, "unknown request");
    }
  } catch (error) {
    reply(m.id, false, error);
  }
};
