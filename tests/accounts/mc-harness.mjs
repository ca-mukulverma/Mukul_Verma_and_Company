// Runs the Mangalnath & Clump engine (accounts-engine/mc/mvc) through the same runtime the desk window uses
// (public/accounts/mc/mc-runtime.mjs), in Node, with a fake R2 (memory) and the fake two-company Tally
// (tests/accounts/mc_mock_tally.py, made-up data). docs/ACCOUNTS.md section 5.
//
// Needs the Pyodide 0.27.7 distribution and the pure-Python wheels on disk (as the Gudakesa tests):
//   GK_PYODIDE_DIR=/path/to/pyodide  GK_WHEELS_DIR=/path/to/wheels   (the npm package "pyodide@0.27.7" works too)
// PYTHON = the Python with openpyxl used for the fake Tally and statement (default "python3", "python" on Windows).
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { root, PYODIDE_DIR, WHEELS_DIR, ready, fakeStore, freePort } from "./gk-harness.mjs";

export { root, ready, fakeStore, freePort };
export const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

const { McRuntime } = await import(pathToFileURL(path.join(root, "public/accounts/mc/mc-runtime.mjs")).href);

export function engineZip() {
  const out = path.join(os.tmpdir(), `mc-engine-${process.pid}.zip`);
  execFileSync(PYTHON, [
    "-c",
    "import sys, zipfile, os\nsrc=sys.argv[1]\nwith zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED) as z:\n" +
      "  for r,_,fs in os.walk(src):\n    for f in fs:\n      if '__pycache__' in r: continue\n" +
      "      p=os.path.join(r,f); z.write(p, os.path.relpath(p, os.path.dirname(src)))",
    path.join(root, "accounts-engine/mc/mvc"),
    out,
  ]);
  return new Uint8Array(fs.readFileSync(out));
}

export function statement(account = "11112222333344") {
  const out = path.join(os.tmpdir(), `mc-stmt-${process.pid}-${account}.xlsx`);
  execFileSync(PYTHON, [path.join(root, "tests/accounts/mc_make_statement.py"), out, account]);
  return new Uint8Array(fs.readFileSync(out));
}

// client: "" = Mangalnath & Clump's two companies; "advitiya" = Advitiya Imaging (made-up data in mc_mock_tally.py)
export async function startMockTally(client = "") {
  const port = await freePort();
  const child = spawn(PYTHON, [path.join(root, "tests/accounts/mc_mock_tally.py")], { env: { ...process.env, MOCKPORT: String(port), MOCK_CLIENT: client }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/`);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  return { port, stop: () => child.kill() };
}

// The extension's answer for a Tally request (decoded like the extension does)
export async function tallyAsk(port, xml) {
  const r = await fetch(`http://127.0.0.1:${port}`, { method: "POST", body: xml, headers: { "Content-Type": "text/xml" } });
  return { ok: true, text: new TextDecoder("utf-8").decode(new Uint8Array(await r.arrayBuffer())) };
}

export async function runtime(store, { tallyPort, http, user = { login: "test@mvc", name: "Test Staff", role: "staff" }, pack } = {}) {
  const { loadPyodide } = await import(pathToFileURL(path.join(PYODIDE_DIR, "pyodide.mjs")).href);
  const zip = engineZip();
  const wheelFiles = fs.readdirSync(WHEELS_DIR).filter((f) => f.endsWith(".whl")).map((f) => [f, new Uint8Array(fs.readFileSync(path.join(WHEELS_DIR, f)))]);
  const progress = [];
  const rt = new McRuntime({
    loadPyodide: (o) => loadPyodide(o),
    fetchBytes: async () => zip,
    db: store.db,
    files: store.filesApi,
    progress: (t) => t && progress.push(t),
    tallyUp: async () => (tallyPort ? { ok: true } : { ok: false, error: "Tally not open" }),
    tally: async (xml) => (tallyPort ? tallyAsk(tallyPort, xml) : { ok: false, error: "Tally not open" }),
    http: http ?? (async () => ({ error: "no website in this test" })),
    ocr: async () => ({ ok: false, error: "no OCR in this test" }),
  }, pack ? { pack, label: pack } : undefined);
  rt.progressLog = progress;
  rt.state = await rt.start({ site: "http://portal.test", user, indexURL: PYODIDE_DIR.replace(/\\/g, "/").replace(/\/?$/, "/"), wheelFiles });
  return rt;
}
