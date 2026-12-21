// Mangalnath & Clump Desk engine runtime (docs/ACCOUNTS.md). Runs the desk's own
// Python engine (accounts-engine/mc/mvc, from the mvc-desk repo) in the browser with Pyodide.
// A copy of the first desk runtime with this desk's engine, data file and words.
// Used by mc-worker.mjs in the desk window, and by the tests in Node with
// other adapters, so the same code is tested.
//
// adapters = {
//   loadPyodide(opts)             -> pyodide
//   fetchBytes(url)               -> Uint8Array | null (404)     engine zip, wheels
//   db: { get(etag) -> {status: 200|304|404, bytes, etag}, put(bytes, baseEtag) -> {ok, etag} | {conflict} }
//   files: { list() -> [paths], get(path) -> Uint8Array|null, put(path, bytes) }
//   tally(xml, timeoutMs) -> {ok, text, error}, tallyUp() -> {ok, error}
//   http({method,url,headers,body,files,timeout}) -> {status, body (base64), headers} | {error}
//   ocr({kind, data, page, password, scale}) -> {ok, words:[{text,x0,y0,x1,y1,conf}]}
//   progress(text)
// }

export const PYODIDE_VERSION = "0.27.7";
export const PYODIDE_PACKAGES = ["sqlite3", "pillow", "micropip", "charset-normalizer", "xlrd", "cryptography"];
// Pure-Python libraries the engine uses (PDF invoices, Excel, statement PDFs, .xls for ESIC). Pinned: the versions
// tested with the golden invoices.
export const WHEELS = [
  "et_xmlfile==2.0.0",
  "openpyxl==3.1.5",
  "reportlab==5.1.3",
  "pdfminer.six==20260107",
  "pdfplumber==0.11.11",
  "pypdf==7.3.1",
  "xlwt==1.3.0",
];

const b64 = {
  enc(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  },
  dec(text) {
    const s = atob(text || "");
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  },
};
export { b64 };

async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function gunzip(bytes) {
  if (!(bytes[0] === 0x1f && bytes[1] === 0x8b)) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export class McRuntime {
  // opts.pack: the client pack the window opens (engine mvc/packs/<pack>.py); opts.label: its name in messages.
  // The same engine serves every desk on the MVC Desk Standard (Mangalnath & Clump, Advitiya Imaging …).
  constructor(adapters, opts = {}) {
    this.a = adapters;
    this.pack = opts.pack || "mangalnath_clump";
    this.label = opts.label || "Mangalnath & Clump";
    this.py = null;
    this.web = null;
    this.etag = null;
    this.busy = Promise.resolve();
  }

  async start({ site, user, indexURL, wheelFiles }) {
    const a = this.a;
    a.progress(`Starting the ${this.label} engine …`);
    const py = await a.loadPyodide({ indexURL });
    this.py = py;
    if (py._module && py._module.jspiSupported === false) {
      // The engine waits for Tally / the website inside one action: needs WebAssembly stack switching (JSPI)
      throw new Error("This browser is too old for this desk. Update Google Chrome (version 137 or later).");
    }
    a.progress("Loading the libraries (first time on this computer takes a minute) …");
    await py.loadPackage(PYODIDE_PACKAGES, { messageCallback: () => undefined });
    const micropip = py.pyimport("micropip");
    if (wheelFiles) {
      // Tests: wheels from disk
      py.FS.mkdirTree("/wheels");
      for (const [name, bytes] of wheelFiles) py.FS.writeFile(`/wheels/${name}`, bytes);
      for (const [name] of wheelFiles) await micropip.install.callKwargs(`emfs:/wheels/${name}`, { deps: false });
    } else {
      await micropip.install.callKwargs(WHEELS, { deps: false });
    }
    a.progress(`Loading ${this.label} Desk …`);
    const zip = await a.fetchBytes("engine");
    if (!zip) throw new Error("Could not load the desk engine from the portal");
    py.FS.mkdirTree("/engine");
    py.FS.writeFile("/tmp/engine.zip", zip);
    py.runPython("import zipfile, sys\nzipfile.ZipFile('/tmp/engine.zip').extractall('/engine')\nsys.path.insert(0, '/engine')");

    // the answers the engine waits for
    py.registerJsModule("gkhost", {
      ask: (kind, payload) => this.answer(kind, JSON.parse(payload)).then((r) => JSON.stringify(r ?? null)),
      progress: (text) => a.progress(text),
    });

    a.progress("Opening the data …");
    py.FS.mkdirTree("/data");
    const got = await a.db.get(null);
    if (got.status === 200) {
      py.FS.writeFile("/data/desk.db", await gunzip(got.bytes));
      this.etag = got.etag;
    }
    const remote = await a.files.list();
    this.web = py.pyimport("mvc.web");
    const res = await this.web.start.callPromising(site, py.toPy(user), got.status === 200, py.toPy(remote), this.pack);
    const out = res.toJs({ dict_converter: Object.fromEntries });
    await this.after();
    a.progress("");
    return out;
  }

  // Everything that needs the outside world, asked by mvc/web.py
  async answer(kind, p) {
    const a = this.a;
    const py = this.py;
    try {
      switch (kind) {
        case "tally-up":
          return await a.tallyUp();
        case "tally":
          return await a.tally(p.xml, p.timeout);
        case "http":
          return await a.http(p);
        case "file-get": {
          const bytes = await a.files.get(p.path);
          return bytes ? { ok: true, data: b64.enc(bytes) } : { ok: false };
        }
        case "sleep":
          await new Promise((r) => setTimeout(r, p.ms || 1000));
          return { ok: true };
        case "ocr":
          return await a.ocr(p);
        case "save": {
          const bytes = await gzip(py.FS.readFile("/data/desk.db"));
          const r = await a.db.put(bytes, this.etag);
          if (r.ok) {
            this.etag = r.etag;
            return { ok: true };
          }
          if (r.conflict) {
            const got = await a.db.get(null);
            if (got.status !== 200) return { ok: false, error: "the saved copy could not be read" };
            py.FS.writeFile("/tmp/latest.db", await gunzip(got.bytes));
            this.etag = got.etag;
            return { ok: false, conflict: true, latest: "/tmp/latest.db" };
          }
          return { ok: false, error: r.error || "not saved" };
        }
        case "pull": {
          const got = await a.db.get(this.etag);
          if (got.status === 200) {
            py.FS.writeFile("/tmp/latest.db", await gunzip(got.bytes));
            this.etag = got.etag;
            return { latest: "/tmp/latest.db" };
          }
          return {};
        }
        default:
          return { ok: false, error: `unknown request ${kind}` };
      }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  }

  // New / changed files (PDFs, reports …) to R2
  async after() {
    const list = JSON.parse(this.py.runPython("import json\nfrom mvc import web\njson.dumps(web.changed_files())"));
    for (const rel of list) {
      const bytes = this.py.FS.readFile(`/data/${rel}`);
      await this.a.files.put(rel, bytes);
      this.web.file_saved(rel);
    }
    return list;
  }

  // One engine function, e.g. call("bank_rows"); one at a time
  call(name, args = [], kwargs = {}) {
    const run = async () => {
      const out = await this.web.call.callPromising(name, JSON.stringify(args), JSON.stringify(kwargs));
      const res = JSON.parse(out);
      const files = await this.after();
      if (!res.ok) throw new Error(res.error);
      return { value: res.value, files };
    };
    const p = this.busy.then(run, run);
    this.busy = p.catch(() => undefined);
    return p;
  }

  // Rows for a screen
  q(sql, args = []) {
    const run = async () => {
      const res = JSON.parse(this.web.q(sql, JSON.stringify(args)));
      if (!res.ok) throw new Error(res.error);
      return res.value;
    };
    const p = this.busy.then(run, run);
    this.busy = p.catch(() => undefined);
    return p;
  }

  // Someone else saved meanwhile: load their copy (before a screen opens)
  refresh() {
    const run = async () => {
      const out = await this.web.refresh_if_changed.callPromising();
      return !!out;
    };
    const p = this.busy.then(run, run);
    this.busy = p.catch(() => undefined);
    return p;
  }

  // A file chosen in the window: into /data; returns its path for the engine
  putFile(rel, bytes) {
    const run = async () => this.web.put_file(rel, b64.enc(bytes));
    const p = this.busy.then(run, run);
    this.busy = p.catch(() => undefined);
    return p;
  }

  // A file to show / download
  async getFile(path) {
    const run = async () => {
      const out = await this.web.get_file.callPromising(path);
      return out ? b64.dec(out) : null;
    };
    const p = this.busy.then(run, run);
    this.busy = p.catch(() => undefined);
    return p;
  }
}
