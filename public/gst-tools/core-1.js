// Shared by the GSTR-2B and GSTR-3B pages in public/gst-tools/ (see
// docs/GST_CHAIN.md): the app's saving, edit lock, file uploads, read-only
// view, status bar and the portal's 2B JSON reader. Each page's own bridge
// (gstr2b-1.js, gstr3b-1.js) calls window.GstBridge.start(adapter).
//
// Cached by browsers for a year: change it by adding core-2.js and pointing
// scripts/gst-tools-patch.mjs (CORE) at it, never by editing it in place.
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);
  const toolId = params.get("tool");
  const API = "/api/gst-tools/" + encodeURIComponent(toolId || "");
  const PAGE_VERSION = (document.querySelector('meta[name="wb-version"]') || {}).content || "";
  const HEARTBEAT_MS = 45000;
  const QUIET_MS = 8000;
  const MAX_WAIT_MS = 30000;
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const time = (iso) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  const day = (iso) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const when = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? time(iso) : day(iso) + ", " + time(iso));
  const money = (v) => (v === null || v === undefined || isNaN(v) ? "" : Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

  // This tab's lock token (a reload keeps the lock; another tab only views)
  const TOKEN = (() => {
    const k = "gst-tool-tab-" + toolId;
    let t = null;
    try { t = sessionStorage.getItem(k); } catch { /* storage blocked */ }
    if (!t || !/^[A-Za-z0-9_-]{16,40}$/.test(t)) {
      t = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      try { sessionStorage.setItem(k, t); } catch { /* storage blocked */ }
    }
    return t;
  })();

  // ─── Look ──────────────────────────────────────────────────────────────────
  const css = document.createElement("style");
  css.textContent =
    ".wb-bar{position:sticky;top:0;z-index:20;display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin:0 0 14px;padding:10px 14px;border:1px solid var(--line,#ddd);border-radius:10px;background:var(--card,#fff);box-shadow:0 2px 8px rgba(0,0,0,.06);font:13px/1.4 system-ui,sans-serif}" +
    ".wb-bar b{font-weight:600}.wb-bar .wb-sp{flex:1}.wb-bar .wb-st{color:var(--muted,#666)}.wb-bar .wb-st.bad{color:#b42318}.wb-bar .wb-st.ok{color:#067647}" +
    ".wb-bar button,.wb-x button{font:inherit;padding:5px 12px;border-radius:7px;border:1px solid var(--line,#ccc);background:var(--card,#fff);cursor:pointer}.wb-bar button.primary,.wb-x button.primary{background:#1d4ed8;border-color:#1d4ed8;color:#fff}.wb-bar button:disabled,.wb-x button:disabled{opacity:.5;cursor:default}" +
    ".wb-note{flex-basis:100%;padding:8px 10px;border-radius:7px;background:#fff7e6;border:1px solid #f5c26b;color:#7a4b00}.wb-note.bad{background:#fdecea;border-color:#f5a3a3;color:#8a1c1c}.wb-note.info{background:#eef4ff;border-color:#a8c1f5;color:#1e3a8a}.wb-note.ok{background:#ecfdf3;border-color:#a6e3bf;color:#05603a}" +
    ".wb-x{font:13px/1.45 system-ui,sans-serif}.wb-x table{border-collapse:collapse;width:100%}.wb-x th,.wb-x td{border-bottom:1px solid var(--line,#e5e5e5);padding:5px 7px;text-align:left;vertical-align:top}.wb-x td.n,.wb-x th.n{text-align:right;font-variant-numeric:tabular-nums}" +
    ".wb-x select,.wb-x input[type=text],.wb-x input[type=email],.wb-x input[type=tel]{font:inherit;padding:4px 6px;border:1px solid var(--line,#ccc);border-radius:6px;background:var(--card,#fff)}.wb-x .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}.wb-x .muted{color:var(--muted,#666)}.wb-x .pill{display:inline-block;padding:1px 7px;border-radius:10px;font-size:12px;border:1px solid var(--line,#ccc)}" +
    ".wb-x .scroll{max-height:460px;overflow:auto;border:1px solid var(--line,#e5e5e5);border-radius:8px}.wb-x h3{font:600 15px var(--f-display,system-ui);margin:14px 0 6px}" +
    "body.wb-ro label.drop{pointer-events:none;opacity:.65}body.wb-ro .flist button{display:none}";
  document.head.appendChild(css);
  const bar = document.createElement("div");
  bar.className = "wb-bar";
  bar.innerHTML =
    '<span class="wb-who"><b>Opening…</b></span><span class="wb-st" data-st></span><span class="wb-sp"></span>' +
    '<button type="button" data-save hidden>Save draft</button><button type="button" data-again hidden>Check again</button>' +
    '<span data-extra></span><div class="wb-note" data-note hidden></div>';
  const main = $(".main");
  main.insertBefore(bar, main.firstChild);
  const el = (k) => bar.querySelector("[data-" + k + "]");
  function status(text, kind) {
    const s = el("st");
    s.textContent = text;
    s.className = "wb-st" + (kind ? " " + kind : "");
  }
  function note(html, kind) {
    const n = el("note");
    n.hidden = !html;
    n.className = "wb-note" + (kind ? " " + kind : "");
    n.innerHTML = html || "";
  }

  // ─── State shared with the page bridge ─────────────────────────────────────
  const C = {
    view: null,
    mode: "view",
    restoring: false,
    lost: false,
    pendingUploads: 0,
    fileIds: new WeakMap(), // page file item -> saved file id
    singleIds: {}, // one-file boxes: slot -> saved file id
    uploads: new Map(),
    esc, money, when, day, status, note, bar, $, PAGE_VERSION, TOKEN,
  };
  let adapter = null;
  let firstDirtyAt = 0;
  let saveTimer = null;
  let saving = null;
  let heartbeat = null;

  C.savedText = () => (C.view && C.view.savedAt ? "Saved " + when(C.view.savedAt) + (C.view.savedBy ? " by " + C.view.savedBy : "") : "Nothing saved yet");

  C.api = async function (body, path) {
    const r = await fetch(API + (path || ""), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ token: TOKEN }, body)),
      credentials: "same-origin",
    });
    const data = await r.json().catch(() => ({}));
    if (r.status === 409 && data.lockLost) {
      C.loseLock(data.error);
      throw new Error(data.error);
    }
    if (!r.ok) throw new Error(data.error || "The app said " + r.status);
    return data;
  };
  C.get = async function (path) {
    const r = await fetch(API + (path || ""), { credentials: "same-origin" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || "The app said " + r.status);
    return data;
  };

  // Dates become {$d} in saved JSON and come back as dates
  C.replacer = function (k, v) { return this[k] instanceof Date ? { $d: this[k].toISOString() } : v; };
  C.reviver = (k, v) => (v && typeof v === "object" && typeof v.$d === "string" && Object.keys(v).length === 1 ? new Date(v.$d) : v);

  // ─── Saving ────────────────────────────────────────────────────────────────
  C.changed = function (soon) {
    if (C.mode !== "edit" || C.restoring || C.lost) return;
    const now = Date.now();
    if (!firstDirtyAt) firstDirtyAt = now;
    status("Unsaved changes…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(C.save, soon ? 300 : Math.min(QUIET_MS, Math.max(0, firstDirtyAt + MAX_WAIT_MS - now)));
  };
  C.save = async function () {
    clearTimeout(saveTimer);
    if (C.mode !== "edit" || C.lost) return;
    if (saving) {
      await saving.catch(() => undefined);
      return C.save();
    }
    firstDirtyAt = 0;
    status("Saving…");
    saving = C.api({ action: "save", state: adapter.collect() })
      .then((r) => {
        C.view.savedAt = r.savedAt;
        C.view.savedBy = r.savedBy;
        status(C.pendingUploads ? "Saving files… (" + C.pendingUploads + " left)" : C.savedText(), C.pendingUploads ? "" : "ok");
      })
      .catch((e) => !C.lost && status("Not saved: " + e.message, "bad"))
      .finally(() => { saving = null; });
    return saving;
  };
  C.isDirty = () => !!firstDirtyAt;

  async function gzip(text) {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Response(stream).arrayBuffer();
  }
  // The compact result (R2) and its figures (database)
  C.saveWorking = async function (data, summary) {
    const text = JSON.stringify(data, C.replacer);
    const send = async (gz) => {
      const body = gz ? await gzip(text) : new TextEncoder().encode(text);
      const { url } = await C.api({ action: "working_url", gzip: gz });
      const put = await fetch(url, { method: "PUT", headers: Object.assign({ "Content-Type": "application/json" }, gz ? { "Content-Encoding": "gzip" } : {}), body });
      if (!put.ok) throw new Error("upload failed (" + put.status + ")");
      return body.byteLength;
    };
    let bytes;
    try {
      bytes = await send(typeof CompressionStream !== "undefined");
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      bytes = await send(false);
    }
    await C.api({ action: "working", bytes, summary: JSON.parse(JSON.stringify(summary, C.replacer)) });
  };
  C.loadWorking = async function () {
    const r = await fetch(C.view.working.url);
    if (!r.ok) throw new Error("the saved result could not be read (" + r.status + ")");
    return JSON.parse(await r.text(), C.reviver);
  };

  // ─── Files ─────────────────────────────────────────────────────────────────
  C.fetchFile = async function (meta) {
    const r = await fetch(meta.url);
    if (!r.ok) throw new Error(meta.name + " could not be read (" + r.status + ")");
    const file = new File([await r.blob()], meta.name);
    file.__wbId = meta.id;
    return file;
  };
  C.until = async function (test, ms) {
    for (let t = 0; t < ms; t += 100) {
      if (test()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };

  // ─── The portal's GSTR-2B JSON → the rows the 2B / 3B pages read ──────────
  // (the same fields their Excel reader gives; see read2B in the page)
  const n = (v) => (v === null || v === undefined || v === "" || isNaN(+v) ? 0 : +v);
  function toSerial(s) {
    const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(s || ""));
    if (!m) return null;
    return Math.round((Date.UTC(+m[3], +m[2] - 1, +m[1]) - Date.UTC(1899, 11, 30)) / 86400000);
  }
  function amounts(d) {
    const items = Array.isArray(d.items) ? d.items : [];
    const pick = (k) => (d[k] !== undefined && d[k] !== null ? n(d[k]) : items.reduce((a, i) => a + n(i[k]), 0));
    return { taxable: pick("txval"), I: pick("igst"), C: pick("cgst"), S: pick("sgst"), X: pick("cess") };
  }
  C.read2BJson = function (buf, name) {
    let text;
    try { text = new TextDecoder().decode(buf).replace(/^﻿/, "").trim(); } catch { return null; }
    if (!text.startsWith("{")) return null;
    const j = JSON.parse(text);
    const d = j.data || j;
    if (!d.docdata) {
      if (d.itcsumm) throw new Error("Ye 2B ki summary file hai. Portal se detail wali JSON files (…_1.json, _2.json…) do.");
      throw new Error("GSTR-2B JSON me documents (docdata) nahi mile");
    }
    const dd = d.docdata;
    const out = { b2b: [], b2ba: [], cdnr: [], cdnra: [], impg: [], isd: [], used: [], skipped: [] };
    const avail = (x) => (x === "N" ? "No" : x === "Y" ? "Yes" : x || null);
    const base = (sec, sup, doc) => Object.assign({
      sec, file: name, sheet: "JSON", gstin: sup.ctin ? String(sup.ctin).toUpperCase() : null, name: sup.trdnm || null,
      pos: doc.pos || null, rcm: doc.rev === "Y", value: n(doc.val), period: sup.supprd || null, filing: sup.supfildt || null,
      avail: avail(doc.itcavl), reason: doc.rsn || null, pct: doc.diffprcnt != null ? String(doc.diffprcnt) : null, src: doc.srctyp || null,
      irn: doc.irn || null, irndate: doc.irngendate || null, port: null, origNo: null, origDate: null, type: null, noteKind: null,
    }, amounts(doc));
    (dd.b2b || []).forEach((s) => (s.inv || []).forEach((v) => out.b2b.push(Object.assign(base("b2b", s, v), { no: v.inum, date: toSerial(v.dt), dateRaw: v.dt, type: v.typ || null }))));
    (dd.b2ba || []).forEach((s) => (s.inv || []).forEach((v) => out.b2ba.push(Object.assign(base("b2ba", s, v), { no: v.inum, date: toSerial(v.dt), dateRaw: v.dt, origNo: v.oinum || null, origDate: v.oidt || null }))));
    const note = (sec, list) => (s) => (s.nt || []).forEach((v) => {
      const kind = v.typ === "D" ? "DN" : "CN";
      list.push(Object.assign(base(sec, s, v), { no: v.ntnum, date: toSerial(v.dt), dateRaw: v.dt, type: kind === "DN" ? "Debit Note" : "Credit Note", noteKind: kind, origNo: v.ontnum || null, origDate: v.ontdt || null }));
    });
    (dd.cdnr || []).forEach(note("cdnr", out.cdnr));
    (dd.cdnra || []).forEach(note("cdnra", out.cdnra));
    (dd.impg || []).forEach((v) => out.impg.push(Object.assign(base("impg", {}, v), { no: v.boenum, date: toSerial(v.boedt), dateRaw: v.boedt, port: v.portcode || null, rcm: false })));
    (dd.impgsez || []).forEach((s) => (s.boe || []).forEach((v) => out.impg.push(Object.assign(base("impg", s, v), { no: v.boenum, date: toSerial(v.boedt), dateRaw: v.boedt, port: v.portcode || null, rcm: false }))));
    (dd.isd || []).forEach((s) => (s.doclst || []).forEach((v) => out.isd.push(Object.assign(base("isd", s, v), { no: v.docnum, date: toSerial(v.docdt), dateRaw: v.docdt, type: v.doctyp === "C" ? "ISD Credit Note" : "ISD Invoice", avail: avail(v.itcelg) }))));
    ["b2b", "b2ba", "cdnr", "cdnra", "impg", "isd"].forEach((k) => { if (out[k].length) out.used.push("JSON " + k + " (" + out[k].length + ")"); });
    return out;
  };

  // ─── Hooks from the page ───────────────────────────────────────────────────
  window.WBHook = {
    read2B: (buf, name) => (/\.json$/i.test(name) ? C.read2BJson(buf, name) : null),
    fileAdded(slot, item, file) {
      if (C.restoring && file && file.__wbId) {
        if (adapter.single.has(slot)) C.singleIds[slot] = file.__wbId;
        else C.fileIds.set(item, file.__wbId);
        return;
      }
      if (C.mode !== "edit" || C.lost || !file || (item && item.err)) return;
      const type = file.type || "application/octet-stream";
      C.pendingUploads++;
      status("Saving files… (" + C.pendingUploads + " left)");
      const p = (async () => {
        const link = await C.api({ action: "file", slot, name: file.name.slice(-200), size: file.size, contentType: type });
        const put = await fetch(link.url, { method: "PUT", headers: { "Content-Type": type }, body: file });
        if (!put.ok) throw new Error("upload failed (" + put.status + ")");
        await C.api({ action: "file_done", id: link.id });
        return link.id;
      })();
      C.uploads.set(item, p);
      p.then((id) => { if (adapter.single.has(slot)) C.singleIds[slot] = id; else C.fileIds.set(item, id); })
        .catch((e) => !C.lost && note("<b>" + esc(file.name) + "</b> was not saved: " + esc(e.message) + ". Remove it and add it again.", "bad"))
        .finally(() => { C.pendingUploads--; C.uploads.delete(item); C.changed(true); });
    },
    fileRemoved(slot, item) {
      if (C.mode !== "edit" || C.lost || !item) return;
      const pending = C.uploads.get(item);
      (async () => {
        const id = (adapter.single.has(slot) ? C.singleIds[slot] : C.fileIds.get(item)) || (pending ? await pending.catch(() => null) : null);
        if (adapter.single.has(slot)) delete C.singleIds[slot];
        if (id) await C.api({ action: "file_remove", id });
        C.changed(true);
      })().catch((e) => !C.lost && status("Not saved: " + e.message, "bad"));
    },
    processed(flow) {
      if (C.restoring || !adapter.onProcessed) return;
      adapter.onProcessed(flow);
    },
  };

  // ─── Read-only ─────────────────────────────────────────────────────────────
  C.readOnly = function () {
    document.body.classList.add("wb-ro");
    const apply = () => document.querySelectorAll(adapter.locked).forEach((e) => { if (!e.disabled) e.disabled = true; });
    apply();
    new MutationObserver(apply).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
  };
  C.loseLock = function (message) {
    if (C.lost) return;
    C.lost = true;
    C.mode = "view";
    clearInterval(heartbeat);
    clearTimeout(saveTimer);
    el("save").hidden = true;
    el("again").hidden = false;
    note(esc(message || "Someone else is working on this now.") + " Click <b>Check again</b> to reload it.", "bad");
    status("View only", "bad");
    C.readOnly();
    if (adapter.onReadOnly) adapter.onReadOnly();
  };

  function startEditing() {
    C.mode = "edit";
    el("save").hidden = false;
    el("save").onclick = C.save;
    heartbeat = setInterval(() => {
      C.api({ action: "lock" })
        .then((r) => { if (!r.mine) C.loseLock((r.lockedBy ? r.lockedBy.name : "Someone") + " is working on this now."); })
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    document.addEventListener("change", (e) => { if (e.target.closest && e.target.closest(".main")) C.changed(false); }, true);
    document.addEventListener("input", (e) => { if (e.target.matches && e.target.matches(".main input[type=text], .main textarea")) C.changed(false); }, true);
    window.addEventListener("beforeunload", (e) => { if (C.pendingUploads > 0) { e.preventDefault(); e.returnValue = ""; } });
    window.addEventListener("pagehide", () => {
      if (C.mode !== "edit" || C.lost) return;
      const body = firstDirtyAt ? { token: TOKEN, action: "save", state: adapter.collect(), release: true } : { token: TOKEN, action: "release" };
      navigator.sendBeacon(API, new Blob([JSON.stringify(body)], { type: "application/json" }));
    });
  }

  // ─── Start ─────────────────────────────────────────────────────────────────
  window.GstBridge = {
    C,
    async start(a) {
      adapter = a;
      try {
        if (!toolId) {
          status("Not linked to a client or period", "bad");
          note("Open this from <b>Compliance</b> (the GSTR-3B period) or the <b>client's page → GSTR-2B</b> to have the work saved. Opened like this, nothing is saved.", "bad");
          return;
        }
        const r = await fetch(API + "?token=" + TOKEN, { credentials: "same-origin" });
        if (r.status === 401) { location.href = "/login"; return; }
        const data = await r.json().catch(() => ({}));
        if (!r.ok) { status("Could not open", "bad"); note(esc(data.error || "The app said " + r.status), "bad"); return; }
        C.view = data;
        const v = data.tool;
        if (v.version && PAGE_VERSION && v.version !== PAGE_VERSION && a.pageFor) {
          const target = a.pageFor(v.version);
          if (target) { location.replace(target + "?tool=" + encodeURIComponent(toolId)); return; }
        }
        document.title = data.client.name + " · " + v.label + " " + v.period;
        bar.querySelector(".wb-who").innerHTML = (v.training ? '<span class="pill" style="background:#fff7e6">Training</span> ' : "") +
          "<b>" + esc(data.client.name) + "</b> · " + esc(v.label) + " " + esc(v.period);
        if (!data.storageReady) note("File storage (Cloudflare R2) is not set up, so files can't be saved. See docs/COMPLIANCE.md.", "bad");

        if (v.final || data.rawPurgedAt) {
          document.body.classList.add("wb-final");
          status((v.filedAt ? "Filed on " + day(v.filedAt) + " · " : "") + "view only");
          await a.showFinal();
          C.readOnly();
          return;
        }
        C.restoring = true;
        try {
          if (data.state) await a.restore(data.state);
          else if (data.mode === "edit") await a.prefill();
        } finally {
          C.restoring = false;
        }
        if (data.mode === "edit") {
          startEditing();
          status(C.savedText(), data.savedAt ? "ok" : "");
          if (a.afterOpen) await a.afterOpen(!data.state);
          return;
        }
        el("again").hidden = false;
        el("again").onclick = () => location.reload();
        if (data.lockedBy) note("<b>" + esc(data.lockedBy.name) + "</b> is working on this since " + esc(when(data.lockedBy.since)) + ". You can view and download only. Click <b>Check again</b> once they have closed it.");
        else if (data.lockedByMe) note("You have this open in another tab. Close it there, then click <b>Check again</b> here to work in this one.");
        else { el("again").hidden = true; note(esc(data.why || "You can view this work and download from it."), "info"); }
        status(C.savedText() + " · view only");
        C.readOnly();
        if (a.onReadOnly) a.onReadOnly();
      } catch (e) {
        status("Could not open", "bad");
        note(esc(e.message || String(e)), "bad");
      }
    },
  };
})();
