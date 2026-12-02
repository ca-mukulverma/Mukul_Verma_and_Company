// GSTR-3B Workbench ↔ office app (see docs/GST_CHAIN.md). Loaded after
// core-1.js by public/gst-tools/gstr3b-<version>.html. Adds to the GST desk's
// page: saving and reopening; filling itself from the chain the first time
// (the GSTR-1 working rebuilt from the saved GSTR-1, each month's 2B files and
// finalised ITC / RCM choices, the previous 3B's closing balances, deferred
// ITC to reclaim, the GSTR-1A); a comment on every figure entered or changed;
// and "Finalise", which keeps the 3B summary for the check after filing.
// Cached for a year: change it as gstr3b-2.js (scripts/gst-tools-patch.mjs).
(function () {
  "use strict";
  const W = window.W3, B = window.GstBridge;
  if (!W || !B) return;
  const C = B.C, $ = C.$, esc = C.esc, money = C.money;
  const HEADS = ["I", "C", "S", "X"];
  const HN = { I: "IGST", C: "CGST", S: "SGST", X: "Cess" };

  let chain = null;
  let comments = {}; // row -> comment
  let reclaim = []; // deferred bill ids reclaimed now
  let autoFilled = false;

  // Rows that need a comment when they have a figure, and toggles changed from their default
  const ROWS = [
    ["opening", "Opening ITC balance"], ["cash", "Opening cash balance"], ["rev1", "4B(1) Reversal (permanent)"], ["rev2", "4B(2) Reversal (reclaimable)"],
    ["reclaim", "4D(1) Reclaimed ITC"], ["otherItc", "Other ITC (outside 2B)"], ["otherRcm", "Other RCM"], ["liab1a", "GSTR-1A change in output tax"],
  ];
  const TOGGLES = [["optB2ba", false, "B2BA ITC me joda"], ["optCdnra", false, "CDNRA joda"], ["optImpg", true, "IMPG nahi joda"], ["optIsd", true, "ISD nahi joda"]];
  const vecOf = (k) => W.vec(k);
  const nonZero = (v) => HEADS.some((h) => Math.abs(v[h] || 0) > 0.004);
  function setVec(k, v) {
    HEADS.forEach((h) => { const i = $("#in_" + k + "_" + h); if (i) i.value = v && Math.abs(v[h] || 0) > 0.004 ? String(Math.round(v[h] * 100) / 100) : ""; });
  }
  function needComments() {
    const out = [];
    ROWS.forEach(([k, l]) => {
      const v = vecOf(k);
      const extra = k === "otherRcm" ? W.val("in_otherRcmTx") : k === "liab1a" ? W.val("in_liab1aTx") : 0;
      if (nonZero(v) || Math.abs(extra) > 0.004) out.push({ k, l, v });
    });
    TOGGLES.forEach(([id, def, l]) => { const e = $("#" + id); if (e && e.checked !== def) out.push({ k: id, l, v: null }); });
    return out;
  }
  const missingComments = () => needComments().filter((r) => !(comments[r.k] || "").trim());

  // ─── Sections added to the page ────────────────────────────────────────────
  const box = document.createElement("div");
  box.className = "wb-x";
  box.innerHTML =
    '<div id="wbChain"></div><div id="wbDeferred"></div>' +
    '<h3>Har figure par comment</h3><p class="muted">Jo bhi figure daala ya badla hai (reversal, reclaim, other ITC / RCM, GSTR-1A, opening balances, options), uska kaaran likho. Comment ke bina 3B finalise nahi hoga.</p><div id="wbComments"></div>';
  $("#stepLedger .btns").before(box);
  const fin = document.createElement("section");
  fin.className = "step wb-x";
  fin.id = "wbFinal3b";
  fin.hidden = true;
  fin.innerHTML = '<h2><span class="no">5</span>Finalise GSTR-3B</h2><div data-final></div>';
  $("#stepDl").after(fin);

  // Rebuilt only when the rows change: re-drawing an input someone is typing
  // in (e.g. on the "change" of the amount they just left) would lose it
  let commentKeys = "";
  function renderComments() {
    const list = needComments();
    const edit = C.mode === "edit" && !C.view.tool.finalisedAt;
    const amounts = (r) => (r.v ? HEADS.filter((h) => r.v[h]).map((h) => HN[h] + " " + money(r.v[h])).join(" · ") : "");
    const keys = list.map((r) => r.k).join(",") + "|" + edit;
    if (keys === commentKeys) {
      list.forEach((r) => { const a = $('#wbComments [data-amt="' + r.k + '"]'); if (a) a.textContent = amounts(r); });
      return;
    }
    commentKeys = keys;
    $("#wbComments").innerHTML = list.length
      ? "<table><tbody>" + list.map((r) => "<tr><td style=\"width:38%\">" + esc(r.l) + '<br><span class="muted" data-amt="' + r.k + '">' + amounts(r) + "</span>" +
        '</td><td><input type="text" data-edit data-ck="' + r.k + '" value="' + esc(comments[r.k] || "") + '" style="width:100%"' + (edit ? "" : " disabled") + ' placeholder="Kaaran / source likho"></td></tr>').join("") + "</tbody></table>"
      : '<p class="muted">Abhi koi figure nahi daala gaya.</p>';
  }
  // One listener on the box: the rows are drawn again on every recalculation
  $("#wbComments").addEventListener("input", (e) => {
    const k = e.target.dataset && e.target.dataset.ck;
    if (!k) return;
    comments[k] = e.target.value;
    renderFinal();
  });
  document.querySelector("#stepLedger").addEventListener("input", (e) => { if (!e.target.dataset.ck) renderComments(); });
  document.querySelector("#stepLedger").addEventListener("change", (e) => { if (!e.target.dataset.ck) { renderComments(); renderFinal(); } });

  function renderChain() {
    if (!chain) { $("#wbChain").innerHTML = ""; return; }
    const rows = [];
    chain.gstr1.forEach((g) => rows.push("<tr><td>GSTR-1 " + esc(g.period) + "</td><td>" + (g.url ? "Working saved" + (g.status ? " · " + esc(g.status) : "") : '<span class="pill">Workbench me nahi bana</span>') + "</td></tr>"));
    if (!chain.gstr1.length) rows.push('<tr><td>GSTR-1</td><td><span class="pill">Is period ka GSTR-1 nahi mila</span></td></tr>');
    chain.twoB.forEach((t) => rows.push("<tr><td>GSTR-2B " + esc(t.month) + "</td><td>" + (t.finalised ? "Finalised" : t.id ? '<span class="pill">Finalise nahi hua</span>' : '<span class="pill">Shuru nahi hua</span>') +
      " · " + t.files.length + " file(s)</td></tr>"));
    if (chain.previous) rows.push("<tr><td>Pichhla GSTR-3B</td><td>" + esc(chain.previous.period) + " ka closing balance</td></tr>");
    if (chain.gstr1a) rows.push("<tr><td>GSTR-1A</td><td>Taxable " + money(chain.gstr1a.taxable) + " · Tax " + money(chain.gstr1a.tax) + ' <span class="muted">(neeche GSTR-1A rows me head-wise bharo)</span></td></tr>');
    $("#wbChain").innerHTML = "<h3>Pichhle steps se</h3><table><tbody>" + rows.join("") + "</tbody></table>" +
      (C.mode === "edit" && !C.view.tool.finalisedAt && autoFilled ? '<div class="row"><button type="button" data-edit data-refill>Pichhle steps se dobara bharo</button><span class="muted">2B ya GSTR-1 baad me badla ho to</span></div>' : "");
    const rf = $("#wbChain [data-refill]");
    if (rf) rf.onclick = async () => { rf.disabled = true; await autoFill(true); rf.disabled = false; };
  }

  function renderDeferred() {
    const list = (chain && chain.deferred) || [];
    if (!list.length) { $("#wbDeferred").innerHTML = ""; return; }
    const edit = C.mode === "edit" && !C.view.tool.finalisedAt;
    $("#wbDeferred").innerHTML = "<h3>Pehle defer kiya ITC · ab reclaim karna hai? (4D(1))</h3><div class=\"scroll\"><table><thead><tr><th></th><th>2B month</th><th>Supplier</th><th>Invoice</th><th class=\"n\">IGST</th><th class=\"n\">CGST</th><th class=\"n\">SGST</th></tr></thead><tbody>" +
      list.map((d) => '<tr><td><input type="checkbox" data-edit data-rc="' + esc(d.id) + '"' + (reclaim.includes(d.id) ? " checked" : "") + (edit ? "" : " disabled") + "></td><td>" + esc(d.month) + "</td><td>" + esc(d.supplier || d.gstin) +
        "</td><td>" + esc(d.docNo) + '</td><td class="n">' + money(d.I) + '</td><td class="n">' + money(d.C) + '</td><td class="n">' + money(d.S) + "</td></tr>").join("") + "</tbody></table></div>";
    $("#wbDeferred").querySelectorAll("[data-rc]").forEach((x) => (x.onchange = () => {
      reclaim = list.filter((d) => $('#wbDeferred [data-rc="' + d.id + '"]').checked).map((d) => d.id);
      const sum = { I: 0, C: 0, S: 0, X: 0 };
      list.filter((d) => reclaim.includes(d.id)).forEach((d) => HEADS.forEach((h) => (sum[h] += d[h] || 0)));
      setVec("reclaim", sum);
      if (reclaim.length) comments.reclaim = comments.reclaim || "Pehle defer kiya ITC reclaim: " + reclaim.length + " bill(s) ab books / 2B me theek";
      commentKeys = "";
      renderComments();
      if (W.A.res) W.runCalc();
      C.changed(true);
    }));
  }

  // ─── Filling from the chain ────────────────────────────────────────────────
  async function universalFrom(list) {
    const withData = list.filter((g) => g.url);
    if (!withData.length) return null;
    const version = withData[0].version || "v6";
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    frame.src = "/gstr1-workbench/" + encodeURIComponent(version) + ".html?embed=1";
    document.body.appendChild(frame);
    try {
      if (!(await C.until(() => frame.contentWindow && frame.contentWindow.WB, 60000))) throw new Error("GSTR-1 workbench nahi khula");
      const WB = frame.contentWindow.WB;
      const parts = [];
      for (const g of withData) {
        const r = await fetch(g.url);
        if (!r.ok) throw new Error("GSTR-1 " + g.period + " ki working nahi padhi gayi (" + r.status + ")");
        parts.push(JSON.parse(await r.text(), C.reviver));
      }
      const all = (k) => parts.reduce((a, p) => a.concat(p[k] || []), []);
      const last = parts[parts.length - 1];
      const home = parts[0].home;
      const out = WB.GST.runEngine(all("lines"), all("einvRows"), all("ecdnrRows"), home);
      const u8 = await WB.GST.writeUniversal(WB.tplUni(), { out, einvRows: all("einvRows"), ecdnrRows: all("ecdnrRows"), home, party: last.party, period: last.period, issues: all("issues") });
      const name = "GST_Working_" + ((last.party || C.view.client.name).replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || "Party") + "_" + C.view.tool.returnMonth + ".xlsx";
      return new File([new Uint8Array(u8)], name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    } finally {
      frame.remove();
    }
  }

  async function autoFill(again) {
    const notes = [];
    C.status("Pichhle steps se bhar rahe hain…");
    try {
      chain = await C.get("/chain");
      // 1. The GSTR-1 working, rebuilt from the saved GSTR-1
      try {
        const uni = await universalFrom(chain.gstr1);
        if (uni) await W.onFiles("uni", [uni]);
        else notes.push("GSTR-1 ki working workbench me save nahi hai: Universal Working upload karo.");
      } catch (e) { notes.push(esc(e.message)); }
      // 2. Each month's 2B files (once)
      if (!again || !W.ST.tbA.length) {
        const files = [];
        for (const t of chain.twoB) for (const f of t.files) { try { files.push(await C.fetchFile({ id: null, url: f.url, name: f.name })); } catch (e) { notes.push(esc(e.message)); } }
        files.forEach((f) => delete f.__wbId);
        if (files.length) await W.onFiles("tbA", files);
      }
      const missing = chain.twoB.filter((t) => !t.files.length).map((t) => t.month);
      if (missing.length) notes.push("GSTR-2B files nahi mili: " + missing.join(", ") + ". Upload karo, ya pehle 2B reconciliation karo.");
      const open2B = chain.twoB.filter((t) => t.id && !t.finalised).map((t) => t.month);
      if (open2B.length) notes.push("2B finalise nahi hua: " + open2B.join(", ") + " (uske ITC / RCM choices nahi liye).");
      // 3. The 2B choices: ineligible → 4B(1), deferred → 4B(2), RCM bills from books → other RCM
      const z = () => ({ I: 0, C: 0, S: 0, X: 0 });
      const sum = { rev1: z(), rev2: z(), rcm: Object.assign({ taxable: 0 }, z()) }, n = { inel: 0, defer: 0, rcm: 0 }, months = [];
      chain.twoB.filter((t) => t.summary).forEach((t) => {
        const s = t.summary;
        months.push(t.month);
        HEADS.forEach((h) => { sum.rev1[h] += (s.itc && s.itc.inel && s.itc.inel[h]) || 0; sum.rev2[h] += (s.itc && s.itc.defer && s.itc.defer[h]) || 0; sum.rcm[h] += (s.rcmBooks && s.rcmBooks[h]) || 0; });
        sum.rcm.taxable += (s.rcmBooks && s.rcmBooks.taxable) || 0;
        if (s.n) { n.inel += s.n.inel || 0; n.defer += s.n.defer || 0; n.rcm += s.n.rcm || 0; }
      });
      const src = "GSTR-2B " + months.join(", ");
      setVec("rev1", sum.rev1);
      setVec("rev2", sum.rev2);
      setVec("otherRcm", sum.rcm);
      $("#in_otherRcmTx").value = sum.rcm.taxable ? String(Math.round(sum.rcm.taxable * 100) / 100) : "";
      if (nonZero(sum.rev1)) comments.rev1 = src + ": " + n.inel + " bill(s) ineligible (2B me choice)";
      if (nonZero(sum.rev2)) comments.rev2 = src + ": " + n.defer + " bill(s) defer (books me entry nahi / baad me lenge)";
      if (nonZero(sum.rcm)) comments.otherRcm = src + ": " + n.rcm + " bill(s) RCM (books se)";
      // 4. The previous 3B's closing balances
      if (chain.previous && chain.previous.closing) {
        setVec("opening", chain.previous.closing.credit);
        setVec("cash", chain.previous.closing.cash);
        if (nonZero(vecOf("opening"))) comments.opening = "Pichhle GSTR-3B (" + chain.previous.period + ") ka closing; portal ke credit ledger se milao";
        if (nonZero(vecOf("cash"))) comments.cash = "Pichhle GSTR-3B (" + chain.previous.period + ") ka closing; portal ke cash ledger se milao";
      }
      if (chain.gstr1a) notes.push("GSTR-1A file hua hai (taxable " + money(chain.gstr1a.taxable) + ", tax " + money(chain.gstr1a.tax) + "): GSTR-1A rows me head-wise bharo aur comment likho.");
      autoFilled = true;
      renderChain();
      renderDeferred();
      commentKeys = "";
      renderComments();
      if (!$("#btnCalc").disabled) await W.runCalc(true);
      C.note(notes.length ? notes.join("<br>") : "Pichhle steps se bhar diya: GSTR-1 working, 2B files aur choices" + (chain.previous ? ", opening balance" : "") + ". Check karke Calculate / Finalise karo.", notes.length ? "" : "ok");
      C.changed(true);
    } catch (e) {
      C.note("Pichhle steps se nahi bhara: " + esc(e.message), "bad");
    }
  }

  // ─── Finalise ──────────────────────────────────────────────────────────────
  const tot = (v) => HEADS.reduce((a, h) => a + (+(v && v[h]) || 0), 0);
  function summaryOf(r) {
    const so = r.so, L = r.liab, t4 = r.table4;
    const adjustments = needComments().map((x) => ({ key: x.k, label: x.l, values: x.v, comment: (comments[x.k] || "").trim() }));
    return {
      month: C.view.tool.returnMonth, period: C.view.tool.period,
      liability: { taxable: L.taxableNet, net: L.net, nil: L.nil, nongst: L.nongst, t32: L.t32, gstr1a: vecOf("liab1a"), gstr1aTaxable: W.val("in_liab1aTx") },
      rcm: { taxable: r.rcmTaxable, tax: r.rcmTot },
      table4: t4,
      setoff: { cashPay: so.cashPay, liabFwd: so.liabFwd, rcm: so.rcm },
      closing: { credit: so.creditClose, cash: so.cashClose },
      // The figures the filed GSTR-3B is checked against (Compliance → after filing)
      figures: {
        taxable: Math.round(L.taxableNet * 100) / 100,
        outputTax: Math.round(tot(L.net) * 100) / 100,
        itcClaimed: Math.round(tot(t4.c) * 100) / 100,
        rcmTax: Math.round(tot(r.rcmTot) * 100) / 100,
        cashPaid: Math.round(tot(so.cashPay) * 100) / 100,
      },
      adjustments,
      warnings: { errors: r.warns.filter((w) => w.sev === "ERROR").length, warnings: r.warns.filter((w) => w.sev === "WARNING").length },
    };
  }
  function renderFinal() {
    fin.hidden = !W.A.res && !C.view.tool.finalisedAt;
    if (fin.hidden) return;
    const t = C.view.tool, el = fin.querySelector("[data-final]");
    const miss = missingComments();
    let h = "";
    if (W.A.res) {
      const s = summaryOf(W.A.res);
      h += '<table style="max-width:560px"><tbody><tr><td>3.1(a) Taxable</td><td class="n">' + money(s.figures.taxable) + '</td></tr><tr><td>Output tax</td><td class="n">' + money(s.figures.outputTax) +
        '</td></tr><tr><td>Net ITC · 4C</td><td class="n">' + money(s.figures.itcClaimed) + '</td></tr><tr><td>RCM</td><td class="n">' + money(s.figures.rcmTax) + '</td></tr><tr><td><b>Cash me jama karna</b></td><td class="n"><b>' + money(s.figures.cashPaid) + "</b></td></tr></tbody></table>";
      if (s.warnings.errors) h += '<div class="wb-note bad" style="margin-top:6px">' + s.warnings.errors + " error(s) hain (Errors &amp; warnings tab): finalise se pehle dekho.</div>";
    }
    if (t.finalisedAt) {
      h += '<div class="wb-note ok" style="margin-top:8px">Finalised ' + (t.finalisedBy ? "by " + esc(t.finalisedBy) + " " : "") + "on " + esc(C.when(t.finalisedAt)) + ". File hone ke baad Compliance me filed 3B isi se milaya jaayega.</div>";
      if (C.mode === "edit") h += '<div class="row"><button type="button" data-unfinal>Badlav karna hai (un-finalise)</button></div>';
    } else if (C.mode === "edit" && W.A.res) {
      if (miss.length) h += '<div class="wb-note" style="margin-top:8px">Comment chahiye: ' + miss.map((m) => esc(m.l)).join(", ") + "</div>";
      h += '<div class="row"><button type="button" class="primary" data-fin' + (miss.length ? " disabled" : "") + ">Finalise GSTR-3B</button></div>";
    }
    el.innerHTML = h + "<div data-fmsg></div>";
    const f = el.querySelector("[data-fin]");
    if (f) f.onclick = () => finalise(f);
    const un = el.querySelector("[data-unfinal]");
    if (un) un.onclick = async () => { un.disabled = true; try { await C.api({ action: "unfinalise" }); location.reload(); } catch (e) { el.querySelector("[data-fmsg]").innerHTML = '<div class="wb-note bad">' + esc(e.message) + "</div>"; un.disabled = false; } };
  }
  async function finalise(btn) {
    const msg = fin.querySelector("[data-fmsg]");
    if (C.pendingUploads) { msg.innerHTML = '<div class="wb-note">Files abhi save ho rahi hain, thodi der me dobara dabayein.</div>'; return; }
    btn.disabled = true;
    try {
      await W.runCalc();
      const summary = summaryOf(W.A.res);
      await C.saveWorking({ v: 1, version: C.PAGE_VERSION, summary, inputs: adapter.collect() }, summary);
      const r = await C.api({ action: "finalise", summary, reclaimed: reclaim });
      C.view.tool.finalisedAt = r.finalisedAt;
      C.view.tool.finalisedBy = r.finalisedBy;
      C.view.summary = summary;
      await C.save();
      renderFinal();
      lockForFinal();
    } catch (e) {
      msg.innerHTML = '<div class="wb-note bad">Finalise nahi hua: ' + esc(e.message) + "</div>";
      btn.disabled = false;
    }
  }
  function lockForFinal() {
    if (!C.view.tool.finalisedAt) return;
    document.querySelectorAll(LOCKED).forEach((e) => (e.disabled = true));
    document.body.classList.add("wb-ro");
  }

  // The filed return's saved summary, when its files are gone or it's filed
  function showSummary(s) {
    const row = (l, v) => "<tr><td>" + l + "</td>" + HEADS.map((h) => '<td class="n">' + money(v && v[h]) + "</td>").join("") + "</tr>";
    const t4 = s.table4 || {};
    return '<h3>3.1 Liability</h3><table><thead><tr><th></th><th class="n">IGST</th><th class="n">CGST</th><th class="n">SGST</th><th class="n">Cess</th></tr></thead><tbody>' +
      row("3.1(a) Outward (taxable " + money(s.liability.taxable) + ")", s.liability.net) + row("3.1(d) RCM (taxable " + money(s.rcm.taxable) + ")", s.rcm.tax) + "</tbody></table>" +
      '<h3>4. ITC</h3><table><thead><tr><th></th><th class="n">IGST</th><th class="n">CGST</th><th class="n">SGST</th><th class="n">Cess</th></tr></thead><tbody>' +
      row("4A Total", t4.a) + row("4B(1)", t4.b1) + row("4B(2)", t4.b2) + row("4C Net ITC", t4.c) + row("4D(1) Reclaimed", t4.d1) + "</tbody></table>" +
      '<h3>Payment &amp; closing</h3><table><thead><tr><th></th><th class="n">IGST</th><th class="n">CGST</th><th class="n">SGST</th><th class="n">Cess</th></tr></thead><tbody>' +
      row("Cash me jama", s.setoff.cashPay) + row("Closing credit", s.closing.credit) + row("Closing cash", s.closing.cash) + "</tbody></table>" +
      (s.adjustments && s.adjustments.length ? "<h3>Figures aur comments</h3><table><tbody>" + s.adjustments.map((a) => "<tr><td>" + esc(a.label) + "</td><td>" + esc(a.comment) + "</td></tr>").join("") + "</tbody></table>" : "");
  }

  // ─── Saving and reopening ──────────────────────────────────────────────────
  const LOCKED = "#stepFiles input,#ledger input,.toggles input,#mode,#aHome,#btnCalc,.flist button,label.drop input,.wb-x [data-edit]";
  const adapter = {
    single: new Set(["uni"]),
    locked: LOCKED,
    pageFor: (v) => (/^gstr3b-v\d+$/.test(v) ? "/gst-tools/" + v + ".html" : null),
    collect() {
      const files = [];
      if (C.singleIds.uni) files.push({ id: C.singleIds.uni, slot: "uni" });
      W.ST.tbA.forEach((it) => { const id = C.fileIds.get(it); if (id) files.push({ id, slot: "tbA" }); });
      const ledger = {};
      document.querySelectorAll("#ledger input").forEach((i) => { if (i.value !== "") ledger[i.id] = i.value; });
      const opts = {};
      TOGGLES.forEach(([id]) => { const e = $("#" + id); if (e) opts[id] = e.checked; });
      return { v: 1, files, ledger, opts, mode: $("#mode").value, home: $("#aHome").value, calculated: !!W.A.res, comments, reclaim, autoFilled };
    },
    async prefill() { /* filled from the chain once editing starts (afterOpen) */ },
    async restore(s) {
      const byId = new Map(C.view.files.map((f) => [f.id, f]));
      comments = s.comments || {};
      reclaim = s.reclaim || [];
      autoFilled = !!s.autoFilled;
      const problems = [];
      C.status("Saved files khul rahi hain…");
      const uni = (s.files || []).find((f) => f.slot === "uni");
      if (uni && byId.get(uni.id)) { try { await W.onFiles("uni", [await C.fetchFile(byId.get(uni.id))]); } catch (e) { problems.push(e.message); } }
      const tb = [];
      for (const f of (s.files || []).filter((x) => x.slot === "tbA")) { if (byId.get(f.id)) { try { tb.push(await C.fetchFile(byId.get(f.id))); } catch (e) { problems.push(e.message); } } }
      if (tb.length) await W.onFiles("tbA", tb);
      Object.entries(s.ledger || {}).forEach(([id, v]) => { const i = document.getElementById(id); if (i) i.value = v; });
      Object.entries(s.opts || {}).forEach(([id, v]) => { const e = $("#" + id); if (e) e.checked = !!v; });
      if (s.mode) $("#mode").value = s.mode;
      if (s.home) $("#aHome").value = s.home;
      try { chain = await C.get("/chain"); } catch { chain = null; }
      renderChain();
      renderDeferred();
      renderComments();
      if (s.calculated && !$("#btnCalc").disabled) { C.status("Dobara calculate ho raha hai…"); await W.runCalc(); }
      renderFinal();
      if (problems.length) C.note("Kuch saved files nahi khuli: " + esc(problems.join("; ")), "bad");
    },
    async afterOpen(isNew) {
      if (isNew) await autoFill(false);
      lockForFinal();
    },
    onProcessed() { renderComments(); renderFinal(); C.changed(true); },
    onReadOnly() { renderChain(); renderDeferred(); renderComments(); renderFinal(); },
    async showFinal() {
      $("#flowA").hidden = true;
      const s = C.view.summary;
      const div = document.createElement("section");
      div.className = "step wb-x";
      div.innerHTML = s && s.liability
        ? "<h2>GSTR-3B " + esc(C.view.tool.period) + " · finalised working</h2>" + showSummary(s)
        : "<h2>GSTR-3B " + esc(C.view.tool.period) + "</h2><p>Workbench me koi 3B finalise nahi hua tha.</p>";
      $(".main").appendChild(div);
      C.note("Ye GSTR-3B file ho chuka hai: neeche finalised working ka summary hai, sirf dekhne ke liye.", "info");
    },
  };
  B.start(adapter);
})();
