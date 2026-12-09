// Runs the Gudakesa engine (accounts-engine/gudakesa) through the same runtime
// the desk window uses (public/accounts/gudakesa/gk-runtime.mjs), in Node,
// with a fake R2 (memory), the fake Tally (tests/accounts/mock_tally.py, made
// from synthetic data) and no OCR. docs/ACCOUNTS.md → "Tests".
//
// Needs the Pyodide 0.27.7 distribution and the pure-Python wheels on disk:
//   GK_PYODIDE_DIR=/path/to/pyodide  GK_WHEELS_DIR=/path/to/wheels
// and Node started with --experimental-wasm-jspi (Chrome has it on).

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const PYODIDE_DIR = process.env.GK_PYODIDE_DIR;
export const WHEELS_DIR = process.env.GK_WHEELS_DIR;
export const ready = !!(PYODIDE_DIR && WHEELS_DIR && fs.existsSync(PYODIDE_DIR) && fs.existsSync(WHEELS_DIR));

const { GkRuntime } = await import(pathToFileURL(path.join(root, "public/accounts/gudakesa/gk-runtime.mjs")).href);

export function engineZip() {
  const out = path.join(os.tmpdir(), `gk-engine-${process.pid}.zip`);
  execFileSync("python3", [
    "-c",
    "import sys, zipfile, os\nsrc=sys.argv[1]\nwith zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED) as z:\n" +
      "  for r,_,fs in os.walk(src):\n    for f in fs:\n      if '__pycache__' in r: continue\n" +
      "      p=os.path.join(r,f); z.write(p, os.path.relpath(p, os.path.dirname(src)))",
    path.join(root, "accounts-engine/gudakesa/gk"),
    out,
  ]);
  return new Uint8Array(fs.readFileSync(out));
}

// One shared "R2": the database with an ETag, and files
export function fakeStore() {
  let db = null;
  let etag = null;
  let n = 0;
  const files = new Map();
  return {
    files,
    get dbBytes() {
      return db;
    },
    db: {
      async get(have) {
        if (!db) return { status: 404 };
        if (have && have === etag) return { status: 304 };
        return { status: 200, bytes: db, etag };
      },
      async put(bytes, base) {
        if ((base ?? null) !== etag) return { conflict: true };
        db = bytes;
        etag = `"e${++n}"`;
        return { ok: true, etag };
      },
    },
    filesApi: {
      async list() {
        return [...files.keys()];
      },
      async get(p) {
        return files.get(p) ?? null;
      },
      async put(p, bytes) {
        files.set(p, bytes);
      },
    },
  };
}

export async function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export async function startMockTally() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "gk-mock-"));
  const raw = path.join(work, "raw");
  execFileSync("python3", [path.join(root, "tests/accounts/make_fake_extract.py"), raw]);
  const port = await freePort();
  const log = path.join(work, "imports.xml");
  const child = spawn("python3", [path.join(root, "tests/accounts/mock_tally.py"), raw], {
    env: { ...process.env, MOCKPORT: String(port), MOCK_LOG: log },
    stdio: "ignore",
  });
  await new Promise((r) => setTimeout(r, 1200));
  return { port, log, stop: () => child.kill() };
}

export async function runtime(store, { tallyPort, user = { login: "test@mvc", name: "Test Staff", role: "staff" } } = {}) {
  const { loadPyodide } = await import(pathToFileURL(path.join(PYODIDE_DIR, "pyodide.mjs")).href);
  const zip = engineZip();
  const wheelFiles = fs.readdirSync(WHEELS_DIR).filter((f) => f.endsWith(".whl")).map((f) => [f, new Uint8Array(fs.readFileSync(path.join(WHEELS_DIR, f)))]);
  const progress = [];
  const rt = new GkRuntime({
    loadPyodide: (o) => loadPyodide(o),
    fetchBytes: async () => zip,
    db: store.db,
    files: store.filesApi,
    progress: (t) => t && progress.push(t),
    tallyUp: async () => (tallyPort ? { ok: true } : { ok: false, error: "Tally not open" }),
    tally: async (xml) => {
      if (!tallyPort) return { ok: false, error: "Tally not open" };
      const r = await fetch(`http://127.0.0.1:${tallyPort}`, { method: "POST", body: xml, headers: { "Content-Type": "text/xml" } });
      // decoded like the extension does (Tally answers in UTF-8 or UTF-16)
      const b = new Uint8Array(await r.arrayBuffer());
      const enc = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : b.length > 3 && b[1] === 0 && b[3] === 0 ? "utf-16le" : "utf-8";
      return { ok: true, text: new TextDecoder(enc).decode(b) };
    },
    http: async () => ({ error: "no website in this test" }),
    ocr: async () => ({ ok: false, error: "no OCR in this test" }),
  });
  rt.progressLog = progress;
  await rt.start({ site: "http://portal.test", user, indexURL: PYODIDE_DIR.replace(/\/?$/, "/"), wheelFiles });
  rt.py.FS.writeFile("/engine/gk/webtest.py", fs.readFileSync(path.join(root, "tests/accounts/webtest.py")));
  return rt;
}
