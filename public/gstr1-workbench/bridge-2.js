// GSTR-1 Workbench ↔ office app (see docs/GSTR1_WORKBENCH.md).
//
// Loaded by public/gstr1-workbench/<version>.html, opened from a GSTR-1 period
// in Compliance (?item=<compliance item id>). It:
//  - reopens the saved work: the uploaded files (from R2), the choices made
//    and the column mapping, and processes again where it was processed;
//  - saves as staff work (after each upload, removal and step, otherwise at
//    most every 30 seconds) and on "Save draft";
//  - holds the edit lock while the page is open: anyone else sees the work
//    read-only, with who is working on it;
//  - after processing, saves the compact working (the register lines, not the
//    Excel) and its GSTR-3B figures, which stay after the files are deleted;
//  - once the GSTR-1 is filed, shows that final working read-only, with the
//    Universal Working and the GST utility to download.
//
// The workbench file itself is changed only by scripts/gstr1-workbench-patch.mjs,
// which adds the hooks used here (window.WBHook) and exposes window.WB.
//
// bridge-2 (replaces bridge-1 for v6): also opens a training session's GSTR-1
// (?tool=<GstTool id>, saved through /api/gst-tools, see docs/GST_CHAIN.md),
// and does nothing with ?embed=1 (the GSTR-3B page loads the workbench hidden
// to rebuild a saved GSTR-1 working).
//
// This file is cached by browsers for a year: change it by adding bridge-3.js
// and pointing the patch script (BRIDGE) at it, never by editing it in place.
(function () {
  "use strict";
  const W = window.WB;
  if (!W) return;
  const GST = W.GST;
  const $ = (s) => document.querySelector(s);
  const q = new URLSearchParams(location.search);
  if (q.get("embed") === "1") return;
  const toolId = q.get("tool");
  const itemId = q.get("item") || toolId;
  const API = toolId ? "/api/gst-tools/" + encodeURIComponent(toolId) : "/api/compliance/gstr1-workbench/" + encodeURIComponent(itemId || "");
  const PAGE_VERSION = (document.querySelector('meta[name="wb-version"]') || {}).content || "";
  // This tab's lock token: kept for the tab, so a reload gets the lock back
  // while another tab of the same person only views
  const TOKEN = (() => {
    const k = (toolId ? "gst-tool-tab-" : "gstr1-workbench-tab-") + itemId;
    let t = null;
    try { t = sessionStorage.getItem(k); } catch { /* storage blocked */ }
    if (!t || !/^[A-Za-z0-9_-]{16,40}$/.test(t)) {
      t = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      try { sessionStorage.setItem(k, t); } catch { /* storage blocked */ }
    }
    return t;
  })();
  const SINGLE = new Set(["uni", "utilA", "utilB"]);
  const MULTI_A = ["sales", "cn", "dn", "eb2b", "ecdnr", "hsn", "doc"];
  const MULTI_B = ["hsnB", "docB"];
  const HEARTBEAT_MS = 45000;
  const QUIET_MS = 8000; // save this long after the last change…
  const MAX_WAIT_MS = 30000; // …but at most this long after the first unsaved one

  let view = null;
  let mode = "view"; // "edit": this page holds the lock and saves
  let restoring = false;
  let lost = false;
  let firstDirtyAt = 0;
  let saveTimer = null;
  let saving = null;
  let heartbeat = null;
  const fileIds = new WeakMap(); // workbench file item -> saved file id
  const uploads = new Map(); // workbench file item -> upload promise
  const singleIds = {}; // one-file boxes: slot -> saved file id
  let pendingUploads = 0;

  // ─── Look ──────────────────────────────────────────────────────────────────
  const css = document.createElement("style");
  css.textContent =
    ".wb-bar{position:sticky;top:0;z-index:20;display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin:0 0 14px;padding:10px 14px;border:1px solid var(--line,#ddd);border-radius:10px;background:var(--card,#fff);box-shadow:0 2px 8px rgba(0,0,0,.06);font:13px/1.4 system-ui,sans-serif}" +
    ".wb-bar b{font-weight:600}.wb-bar .wb-sp{flex:1}.wb-bar .wb-st{color:var(--muted,#666)}.wb-bar .wb-st.bad{color:#b42318}.wb-bar .wb-st.ok{color:#067647}" +
    ".wb-bar button{font:inherit;padding:5px 12px;border-radius:7px;border:1px solid var(--line,#ccc);background:var(--card,#fff);cursor:pointer}.wb-bar button.primary{background:#1d4ed8;border-color:#1d4ed8;color:#fff}.wb-bar button:disabled{opacity:.5;cursor:default}" +
    ".wb-note{flex-basis:100%;padding:8px 10px;border-radius:7px;background:#fff7e6;border:1px solid #f5c26b;color:#7a4b00}.wb-note.bad{background:#fdecea;border-color:#f5a3a3;color:#8a1c1c}.wb-note.info{background:#eef4ff;border-color:#a8c1f5;color:#1e3a8a}" +
    "body.wb-ro label.drop{pointer-events:none;opacity:.65}body.wb-ro .flist button{display:none}body.wb-final .modes,body.wb-final #stepUniB{display:none}";
  document.head.appendChild(css);

  const bar = document.createElement("div");
  bar.className = "wb-bar";
  bar.innerHTML =
    '<span class="wb-who"><b>GSTR-1 Workbench</b></span><span class="wb-st" data-st>Opening…</span><span class="wb-sp"></span>' +
    '<button type="button" data-save hidden>Save draft</button><button type="button" data-again hidden>Check again</button>' +
    '<button type="button" class="primary" data-final hidden>Download Universal Working</button><div class="wb-note" data-note hidden></div>';
  const main = $(".main");
  main.insertBefore(bar, main.firstChild);
  const el = (k) => bar.querySelector("[data-" + k + "]");
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const time = (iso) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  const day = (iso) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const when = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? time(iso) : day(iso) + ", " + time(iso));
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
  function savedText() {
    return view && view.savedAt ? "Saved " + when(view.savedAt) + (view.savedBy ? " by " + view.savedBy : "") : "Nothing saved yet";
  }

  // ─── Server ────────────────────────────────────────────────────────────────
  async function api(body) {
    const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ token: TOKEN }, body)), credentials: "same-origin" });
    const data = await r.json().catch(() => ({}));
    if (r.status === 409 && data.lockLost) {
      loseLock(data.error);
      throw new Error(data.error);
    }
    if (!r.ok) throw new Error(data.error || "The app said " + r.status);
    return data;
  }

  // Dates become {$d: "..."} in saved JSON and come back as dates
  const replacer = function (k, v) {
    return this[k] instanceof Date ? { $d: this[k].toISOString() } : v;
  };
  const reviver = (k, v) => (v && typeof v === "object" && typeof v.$d === "string" && Object.keys(v).length === 1 ? new Date(v.$d) : v);

  // ─── Saving the choices ───────────────────────────────────────────────────
  const val = (s) => ($(s) ? $(s).value : null);
  function setVal(s, v, event) {
    const e = $(s);
    if (!e || v === null || v === undefined) return;
    e.value = String(v);
    if (event) e.dispatchEvent(new Event(event, { bubbles: true }));
  }
  function fileEntry(slot, item) {
    const id = fileIds.get(item);
    if (!id) return null;
    const f = { id, slot };
    if (item.R) f.map = { sheet: item.R.sheet, hdr: item.R.hdr, docType: item.R.docType, cols: item.R.cols.map((c) => [c.index, c.role, c.rate]) };
    return f;
  }
  function collect() {
    const A = W.A, B = W.B, LA = A.list || {}, LB = B.list || {};
    const files = [];
    MULTI_A.forEach((s) => (LA[s] || []).forEach((it) => { const f = fileEntry(s, it); if (f) files.push(f); }));
    MULTI_B.forEach((s) => (LB[s] || []).forEach((it) => { const f = fileEntry(s, it); if (f) files.push(f); }));
    Object.keys(singleIds).forEach((s) => singleIds[s] && files.push({ id: singleIds[s], slot: s }));
    return {
      v: 1,
      mode: $("#modeB").getAttribute("aria-pressed") === "true" ? "B" : "A",
      a: {
        party: val("#aParty"), gstin: val("#aGstin"), home: val("#aHome"), period: val("#aPeriod"), aato: val("#aAato"),
        einv: A.einv, hsnTarget: val("#hsnTargetA"), processed: !!A.result, util: !$("#stepUtilA").hidden, uqc: val("#uqcA"),
      },
      b: { home: val("#bHome"), period: val("#bPeriod"), aato: val("#bAato"), einv: B.einv, hsnTarget: val("#hsnTargetB"), processed: !!B.data, uqc: val("#uqcB") },
      files,
    };
  }
  function changed(soon) {
    if (mode !== "edit" || restoring || lost) return;
    const now = Date.now();
    if (!firstDirtyAt) firstDirtyAt = now;
    status("Unsaved changes…");
    clearTimeout(saveTimer);
    const wait = soon ? 300 : Math.min(QUIET_MS, Math.max(0, firstDirtyAt + MAX_WAIT_MS - now));
    saveTimer = setTimeout(save, wait);
  }
  async function save() {
    clearTimeout(saveTimer);
    if (mode !== "edit" || lost) return;
    if (saving) {
      await saving.catch(() => undefined);
      return save();
    }
    firstDirtyAt = 0;
    status("Saving…");
    saving = api({ action: "save", state: collect() })
      .then((r) => {
        view.savedAt = r.savedAt;
        view.savedBy = r.savedBy;
        status(pendingUploads ? "Saving files… (" + pendingUploads + " left)" : savedText(), pendingUploads ? "" : "ok");
      })
      .catch((e) => !lost && status("Not saved: " + e.message, "bad"))
      .finally(() => { saving = null; });
    return saving;
  }

  // ─── Hooks from the workbench ─────────────────────────────────────────────
  window.WBHook = {
    fileAdded(slot, item, file) {
      if (restoring && file && file.__wbId) {
        if (SINGLE.has(slot)) singleIds[slot] = file.__wbId;
        else fileIds.set(item, file.__wbId);
        return;
      }
      if (mode !== "edit" || lost || !file || (item && item.err)) return;
      const type = file.type || "application/octet-stream";
      pendingUploads++;
      status("Saving files… (" + pendingUploads + " left)");
      const p = (async () => {
        const link = await api({ action: "file", slot, name: file.name.slice(-200), size: file.size, contentType: type });
        const put = await fetch(link.url, { method: "PUT", headers: { "Content-Type": type }, body: file });
        if (!put.ok) throw new Error("upload failed (" + put.status + ")");
        await api({ action: "file_done", id: link.id });
        return link.id;
      })();
      uploads.set(item, p);
      p.then((id) => {
        if (SINGLE.has(slot)) singleIds[slot] = id;
        else fileIds.set(item, id);
      })
        .catch((e) => !lost && note("<b>" + esc(file.name) + "</b> was not saved: " + esc(e.message) + ". Remove it and add it again.", "bad"))
        .finally(() => {
          pendingUploads--;
          uploads.delete(item);
          changed(true);
        });
    },
    fileRemoved(slot, item) {
      if (mode !== "edit" || lost) return;
      const pending = uploads.get(item);
      (async () => {
        const id = fileIds.get(item) || (pending ? await pending.catch(() => null) : null);
        if (id) await api({ action: "file_remove", id });
        changed(true);
      })().catch((e) => !lost && status("Not saved: " + e.message, "bad"));
    },
    processed(flow) {
      if (mode !== "edit" || restoring || lost || document.body.classList.contains("wb-final")) return;
      changed(true);
      saveWorking(flow).catch((e) => !lost && note("The working was processed but not saved: " + esc(e.message) + ". Process again to retry.", "bad"));
    },
  };

  // ─── The compact working ──────────────────────────────────────────────────
  function compactOf(flow) {
    const A = W.A, B = W.B;
    if (flow === "A") {
      const r = A.result;
      return {
        v: 1, version: PAGE_VERSION, flow: "A", party: val("#aParty") || null, gstin: val("#aGstin") || null,
        period: W.periodText() || null, month: val("#aPeriod"), aato: +val("#aAato"), home: r.home, einv: !!A.einv,
        lines: r.lines, einvRows: A.einv ? A.einvRows : [], ecdnrRows: A.einv ? A.ecdnrRows : [], issues: r.issues,
      };
    }
    const d = B.data, home = +val("#bHome");
    const einvRows = B.einv ? d.einvRows : [], ecdnrRows = B.einv ? d.ecdnrRows : [];
    const o = GST.runEngine(d.lines, einvRows, ecdnrRows, home);
    const issues = GST.collectIssues(o, null, home, B.einv, { period: W.monthOf(val("#bPeriod")), hsnDigits: +val("#bAato") });
    return {
      v: 1, version: PAGE_VERSION, flow: "B", party: d.party || null, gstin: null, period: d.period || null, month: val("#bPeriod"),
      aato: +val("#bAato"), home, einv: !!B.einv, lines: d.lines, einvRows, ecdnrRows, issues,
    };
  }
  async function gzip(text) {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Response(stream).arrayBuffer();
  }
  async function saveWorking(flow) {
    const c = compactOf(flow);
    const text = JSON.stringify(c, replacer);
    const o = GST.runEngine(c.lines, c.einvRows, c.ecdnrRows, c.home);
    const s = GST.summary3B(o, c.home);
    const count = (sev) => c.issues.filter((i) => i.sev === sev).length;
    const summary = JSON.parse(JSON.stringify({
      version: PAGE_VERSION, flow, month: c.month, period: c.period, party: c.party, gstin: c.gstin, home: c.home, einv: c.einv,
      lines: c.lines.length, documents: new Set(o._base.map((r) => r["Invoice Type"] + "|" + r["Invoice Number"])).size,
      errors: count("ERROR"), warnings: count("WARNING"), table31: s,
    }, replacer));
    status("Saving the working…");
    const send = async (gz) => {
      const body = gz ? await gzip(text) : new TextEncoder().encode(text);
      const { url } = await api({ action: "working_url", gzip: gz });
      const put = await fetch(url, { method: "PUT", headers: Object.assign({ "Content-Type": "application/json" }, gz ? { "Content-Encoding": "gzip" } : {}), body });
      if (!put.ok) throw new Error("upload failed (" + put.status + ")");
      return body.byteLength;
    };
    let bytes;
    try {
      bytes = await send(typeof CompressionStream !== "undefined");
    } catch (e) {
      // "Failed to fetch": the bucket's CORS policy doesn't allow Content-Encoding
      if (!(e instanceof TypeError)) throw e;
      bytes = await send(false);
    }
    await api({ action: "working", bytes, summary });
    status(savedText() + " · working saved", "ok");
  }
  async function loadWorking() {
    const r = await fetch(view.working.url);
    if (!r.ok) throw new Error("the saved working could not be read (" + r.status + ")");
    return JSON.parse(await r.text(), reviver);
  }
  async function downloadFinal(c) {
    const btn = el("final");
    btn.disabled = true;
    try {
      const o = GST.runEngine(c.lines, c.einvRows, c.ecdnrRows, c.home);
      const u8 = await GST.writeUniversal(W.tplUni(), { out: o, einvRows: c.einvRows, ecdnrRows: c.ecdnrRows, home: c.home, party: c.party, period: c.period, issues: c.issues });
      const tag = ((c.party || "Party").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || "Party") + (c.month ? "_" + c.month : "");
      await W.saveFile("GST_Working_" + tag + ".xlsx", u8, el("note"));
    } catch (e) {
      note("The working could not be made: " + esc(e.message), "bad");
    }
    btn.disabled = false;
  }

  // ─── Reopening saved work ─────────────────────────────────────────────────
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function until(test, ms) {
    for (let t = 0; t < ms; t += 100) {
      if (test()) return true;
      await wait(100);
    }
    return false;
  }
  function labelFor(slot) {
    const inp = document.querySelector('input[data-slot="' + slot + '"]');
    return inp ? inp.closest("label.drop") : null;
  }
  async function fetchFile(meta) {
    const r = await fetch(meta.url);
    if (!r.ok) throw new Error(meta.name + " could not be read (" + r.status + ")");
    const file = new File([await r.blob()], meta.name);
    file.__wbId = meta.id;
    return file;
  }
  function applyMap(slot, id, map) {
    const item = ((W.A.list || {})[slot] || []).find((it) => fileIds.get(it) === id);
    const R = item && item.R;
    if (!R || !map) return;
    if (map.sheet && map.sheet !== R.sheet && item.wb.SheetNames.includes(map.sheet)) {
      R.sheet = map.sheet;
      R.rows = GST.aoa(item.wb, R.sheet);
    }
    R.hdr = map.hdr;
    R.cols = GST.classifyColumns(R.rows, R.hdr);
    (map.cols || []).forEach(([i, role, rate]) => {
      const c = R.cols.find((x) => x.index === i);
      if (c) { c.role = role; c.rate = rate; }
    });
    R.docType = map.docType;
  }
  async function addFiles(list, byId, problems) {
    for (const f of list) {
      const meta = byId.get(f.id);
      const lab = labelFor(f.slot);
      if (!meta || !lab) continue;
      try {
        const file = await fetchFile(meta);
        if (SINGLE.has(f.slot)) await W.handleFile(f.slot, file, lab);
        else await W.handleFiles(f.slot, [file], lab);
        if (f.map) applyMap(f.slot, f.id, f.map);
      } catch (e) {
        problems.push(e.message);
      }
    }
  }
  async function restore(state) {
    const byId = new Map(view.files.map((f) => [f.id, f]));
    const files = state.files || [];
    const util = (f) => f.slot === "utilA" || f.slot === "utilB";
    const problems = [];
    const a = state.a || {}, b = state.b || {};
    W.setMode(state.mode === "B" ? "B" : "A");
    setVal("#aParty", a.party);
    setVal("#aGstin", a.gstin, "input");
    setVal("#aHome", a.home);
    setVal("#aPeriod", a.period);
    setVal("#aAato", a.aato);
    setVal("#hsnTargetA", a.hsnTarget);
    setVal("#hsnTargetB", b.hsnTarget);
    if (a.einv === true || a.einv === false) W.setEinv(a.einv);
    status("Opening the saved files…");
    await addFiles(files.filter((f) => !util(f)), byId, problems);
    if (files.some((f) => f.map)) W.renderMaps();
    W.validateA();

    if (a.processed && !$("#btnProcess").disabled) {
      status("Processing again…");
      $("#btnProcess").click();
      await until(() => W.A.result || $("#procMsg .msg"), 120000);
      if (a.util && W.A.result) {
        $("#btnProceed").click();
        setVal("#uqcA", a.uqc);
        await addFiles(files.filter((f) => f.slot === "utilA"), byId, problems);
      }
    }
    if (b.processed && W.B.file) {
      $("#btnB").click();
      if (await until(() => W.B.data || $("#bMsg .msg"), 120000) && W.B.data) {
        setVal("#bHome", b.home);
        setVal("#bPeriod", b.period);
        setVal("#bAato", b.aato);
        W.setEinvB(!!b.einv);
        W.runB();
        setVal("#uqcB", b.uqc);
        await addFiles(files.filter((f) => f.slot === "utilB"), byId, problems);
      }
    } else {
      setVal("#bHome", b.home);
      setVal("#bPeriod", b.period);
      setVal("#bAato", b.aato);
      if (b.einv === true || b.einv === false) W.setEinvB(b.einv);
    }
    if (problems.length) note("Some saved files could not be opened: " + esc(problems.join("; ")), "bad");
  }
  function prefill() {
    setVal("#aParty", view.client.name);
    if (view.client.gstin) setVal("#aGstin", view.client.gstin, "input");
    setVal("#aPeriod", view.item.returnMonth);
    setVal("#bPeriod", view.item.returnMonth);
    const code = parseInt(String(view.client.gstin || "").slice(0, 2), 10);
    if (code && GST.STATES[code]) setVal("#bHome", code);
  }

  // ─── Read-only ─────────────────────────────────────────────────────────────
  const LOCKED =
    "#modeA,#modeB,#stepPartyA input,#stepPartyA select,#stepPartyA button,#stepFiles input,#stepFiles select,#btnProcess," +
    "#stepUniB input,#stepUniB select,#stepUniB button,.flist button,label.drop input";
  function readOnly() {
    document.body.classList.add("wb-ro");
    const apply = () => document.querySelectorAll(LOCKED).forEach((e) => { if (!e.disabled) e.disabled = true; });
    apply();
    new MutationObserver(apply).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
  }
  function loseLock(message) {
    if (lost) return;
    lost = true;
    mode = "view";
    clearInterval(heartbeat);
    clearTimeout(saveTimer);
    el("save").hidden = true;
    el("again").hidden = false;
    note(esc(message || "Someone else is working on this now.") + " Click <b>Check again</b> to reload it.", "bad");
    status("View only", "bad");
    readOnly();
  }

  // ─── Final (filed) work ───────────────────────────────────────────────────
  async function showFinal() {
    document.body.classList.add("wb-final", "wb-ro");
    const filed = view.item.filedAt ? " on " + day(view.item.filedAt) : "";
    status("Filed" + filed + " · view only");
    if (!view.working) {
      note("This GSTR-1 is " + (view.item.status === "not_required" ? "marked not required" : "filed" + filed) + ". No working was saved in the workbench for it.", "info");
      $("#flowA").hidden = true;
      $("#flowB").hidden = true;
      return;
    }
    note("This GSTR-1 is filed" + filed + ". Below is its final working, view and download only. The Universal Working is made again from the saved data when you download it.", "info");
    const c = await loadWorking();
    W.setMode("B");
    W.B.data = { lines: c.lines, einvRows: c.einvRows, ecdnrRows: c.ecdnrRows, home: c.home, party: c.party, period: c.period };
    W.B.tag = ((c.party || "Party").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || "Party") + (c.month ? "_" + c.month : "");
    setVal("#bHome", c.home);
    setVal("#bPeriod", c.month);
    setVal("#bAato", c.aato);
    W.setEinvB(!!c.einv);
    W.runB();
    $("#bInfo").textContent = (c.party || "") + " · " + (c.period || "") + " · " + c.lines.length + " lines";
    const btn = el("final");
    btn.hidden = false;
    btn.onclick = () => downloadFinal(c);
    readOnly();
  }

  // ─── Start ─────────────────────────────────────────────────────────────────
  function startEditing() {
    mode = "edit";
    el("save").hidden = false;
    el("save").onclick = save;
    heartbeat = setInterval(() => {
      api({ action: "lock" })
        .then((r) => { if (!r.mine) loseLock((r.lockedBy ? r.lockedBy.name : "Someone") + " is working on this now."); })
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    // Any change in the workbench is saved
    document.addEventListener("change", (e) => { if (e.target.closest && e.target.closest("#flowA,#flowB")) changed(false); }, true);
    document.addEventListener("input", (e) => { if (e.target.matches && e.target.matches("#aParty,#aGstin")) changed(false); }, true);
    document.addEventListener("click", (e) => {
      if (e.target.closest && e.target.closest("#modeA,#modeB,#einvYes,#einvNo,#bEinvYes,#bEinvNo,#btnProceed")) changed(true);
    }, true);
    window.addEventListener("beforeunload", (e) => {
      if (pendingUploads > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
    // Closing the page: the last changes and the lock go in one beacon
    window.addEventListener("pagehide", () => {
      if (mode !== "edit" || lost) return;
      const body = firstDirtyAt ? { token: TOKEN, action: "save", state: collect(), release: true } : { token: TOKEN, action: "release" };
      navigator.sendBeacon(API, new Blob([JSON.stringify(body)], { type: "application/json" }));
    });
  }

  async function start() {
    if (!itemId) {
      status("Not linked to a GSTR-1 period", "bad");
      note("Open this from <b>Compliance → the client's GSTR-1 period → Open GSTR-1 Workbench</b> to have the work saved. Opened like this, nothing is saved.", "bad");
      return;
    }
    const r = await fetch(API + "?token=" + TOKEN, { credentials: "same-origin" });
    if (r.status === 401) {
      location.href = "/login";
      return;
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      status("Could not open", "bad");
      note(esc(data.error || "The app said " + r.status), "bad");
      return;
    }
    view = data;
    // A training tool (/api/gst-tools) describes its period as "tool"
    if (data.tool) {
      data.item = { period: data.tool.period, returnMonth: data.tool.returnMonth, final: data.tool.final, status: null, filedAt: null };
      data.version = data.tool.version;
    }
    // Work made on another workbench version opens in that version
    if (view.version && PAGE_VERSION && view.version !== PAGE_VERSION) {
      location.replace("/gstr1-workbench/" + encodeURIComponent(view.version) + ".html?" + (toolId ? "tool=" : "item=") + encodeURIComponent(itemId));
      return;
    }
    document.title = view.client.name + " · GSTR-1 " + view.item.period;
    bar.querySelector(".wb-who").innerHTML = (data.tool && data.tool.training ? '<span style="background:#fff7e6;border:1px solid #f5c26b;border-radius:10px;padding:1px 7px">Training</span> ' : "") +
      "<b>" + esc(view.client.name) + "</b> · GSTR-1 " + esc(view.item.period);
    if (!view.storageReady) note("File storage (Cloudflare R2) is not set up, so files can't be saved. See docs/COMPLIANCE.md.", "bad");

    if (view.item.final || view.rawPurgedAt) return showFinal();

    restoring = true;
    try {
      if (view.state) await restore(view.state);
      else if (view.mode === "edit") prefill();
    } finally {
      restoring = false;
    }

    if (view.mode === "edit") {
      startEditing();
      status(savedText(), view.savedAt ? "ok" : "");
      return;
    }
    // View only: someone else is on it, or this person can't change it
    el("again").hidden = false;
    el("again").onclick = () => location.reload();
    if (view.lockedBy) {
      note("<b>" + esc(view.lockedBy.name) + "</b> is working on this since " + esc(when(view.lockedBy.since)) + ". You can view and download only. Click <b>Check again</b> once they have closed it.");
    } else if (view.lockedByMe) {
      note("You have this open in another tab or window. Close it there, then click <b>Check again</b> here to work in this one.");
    } else if (!view.canEdit) {
      el("again").hidden = true;
      note("You can view this work and download from it. Only the GSTR-1 team, Admins and Partners can change it.", "info");
    }
    status(savedText() + " · view only");
    readOnly();
  }

  start().catch((e) => {
    status("Could not open", "bad");
    note(esc(e.message || String(e)), "bad");
  });
})();
