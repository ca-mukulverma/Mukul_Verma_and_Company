// GSTR-2B Reconciliation ↔ office app (see docs/GST_CHAIN.md). Loaded after
// core-1.js by public/gst-tools/gstr2b-<version>.html. Adds to the GST desk's
// page: saving and reopening, the portal's 2B JSON, ITC / RCM choices per bill
// (prima facie suggested, staff change them), the two lists to send (bills to
// enter in Tally; bills the suppliers haven't reported) by email, WhatsApp or
// to the client's Desk, and "Finalise", which passes the result to the
// GSTR-3B and updates the client's bills record.
// Cached for a year: change it as gstr2b-2.js (scripts/gst-tools-patch.mjs).
(function () {
  "use strict";
  const W = window.W2, B = window.GstBridge;
  if (!W || !B) return;
  const C = B.C, $ = C.$, esc = C.esc, money = C.money;
  const G3 = window.G3, GST = window.GST;

  let dec = {}; // staff's changes to the suggested choices: key -> { itc, rcm }
  const filter = { f: "decide", q: "" };

  // ─── Rows and choices ──────────────────────────────────────────────────────
  const keyOf = (gstin, kind, no) => (gstin || "-") + "|" + kind + "|" + G3.normNo(no);
  const g = (r) => ({ I: +r.gI || 0, C: +r.gC || 0, S: +r.gS || 0 });
  const b = (r) => ({ I: +r.bI || 0, C: +r.bC || 0, S: +r.bS || 0 });
  const tax = (t) => t.I + t.C + t.S;
  const isoOf = (v) => (typeof v === "number" ? new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10) : null);
  const dateText = (v) => (typeof v === "number" ? GST.serialToStr(v) : v || "");
  const ITC = { take: "Take ITC", inel: "Ineligible · 4B(1)", defer: "Defer · 4B(2)" };

  // What can be chosen for each row, and the prima facie suggestion
  function infoOf(r) {
    const has2B = r.twoBNo !== null && r.twoBNo !== undefined;
    const key = keyOf(r.gstin, r.kind, has2B ? r.twoBNo : r.bookNo);
    const i = { r, key, has2B, fixed: null, sugItc: null, why: "", rcmFixed: false, sugRcm: false };
    if (has2B) {
      if (r.avail && /^n/i.test(r.avail)) i.fixed = "ITC not available in 2B (4D)";
      else if (/B2BA|CDNRA/.test(r.sec || "")) i.fixed = "Amendment: GSTR-3B options";
      else if (r.kind === "Note") i.fixed = "Note: as per 2B";
      else {
        i.sugItc = r.status === "In 2B, not in Books" ? "defer" : "take";
        i.why = r.status === "In 2B, not in Books" ? "Books me entry nahi: entry hone tak defer" : "";
      }
      i.rcmFixed = r.sec === "B2B (RCM)";
    } else {
      i.fixed = "Not in 2B: ITC nahi milega";
      i.sugRcm = !r.gstin && tax(b(r)) > 0;
      if (i.sugRcm) i.why = "Supplier unregistered, tax books me: RCM lagta hai";
    }
    return i;
  }
  const choiceOf = (i) => ({
    itc: i.fixed ? null : (dec[i.key] && dec[i.key].itc) || i.sugItc,
    rcm: i.rcmFixed || (!i.has2B && (dec[i.key] && dec[i.key].rcm !== undefined ? dec[i.key].rcm : i.sugRcm)),
  });
  const changedByStaff = (i) => !!dec[i.key];
  const infos = () => (W.B.R ? W.B.R.rows.map(infoOf) : []);

  function effects() {
    const z = () => ({ I: 0, C: 0, S: 0 });
    const add = (a, t) => { a.I += t.I; a.C += t.C; a.S += t.S; return a; };
    const e = { take: z(), inel: z(), defer: z(), rcmBooks: Object.assign({ taxable: 0 }, z()), n: { inel: 0, defer: 0, rcm: 0 } };
    infos().forEach((i) => {
      const c = choiceOf(i);
      if (c.itc) { add(e[c.itc], g(i.r)); if (c.itc !== "take") e.n[c.itc]++; }
      if (!i.has2B && c.rcm) { add(e.rcmBooks, b(i.r)); e.rcmBooks.taxable += +i.r.bTaxable || 0; e.n.rcm++; }
    });
    const r2 = (t) => { Object.keys(t).forEach((k) => { if (typeof t[k] === "number") t[k] = Math.round(t[k] * 100) / 100; }); return t; };
    ["take", "inel", "defer", "rcmBooks"].forEach((k) => r2(e[k]));
    return e;
  }

  // ─── Sections added under the reconciliation ───────────────────────────────
  const box = document.createElement("div");
  box.className = "wb-x";
  box.innerHTML =
    '<section class="step" id="wbDecide" hidden><h2><span class="no">4</span>ITC &amp; RCM (prima facie)</h2>' +
    '<p class="lead">Har bill par suggestion pehle se laga hai: 2B me hai aur books me bhi → ITC lo; 2B me hai par books me nahi → defer (4B(2)) jab tak entry na ho; 2B me "ITC not available" → 4D. Books me hai par 2B me nahi → ITC nahi; supplier unregistered aur books me tax → RCM. Jahan zaroori ho badlo. Ineligible → 4B(1), Defer → 4B(2), books ke RCM bills → 3B me "Other RCM".</p>' +
    '<div data-totals></div><div class="row" data-filters></div><div class="scroll" data-table></div><p class="muted" data-count></p></section>' +
    '<section class="step" id="wbLists" hidden><h2><span class="no">5</span>Lists: Tally entry &amp; suppliers</h2><div data-lists></div></section>' +
    '<section class="step" id="wbFinal" hidden><h2><span class="no">6</span>Finalise → GSTR-3B</h2><div data-final></div></section>';
  $("#stepRecon").after(box);
  const part = (k) => box.querySelector("[data-" + k + "]");

  function renderTotals() {
    const e = effects();
    part("totals").innerHTML = '<div class="row">' +
      [["ITC liya", tax(e.take)], ["Ineligible · 4B(1) · " + e.n.inel + " bills", tax(e.inel)], ["Defer · 4B(2) · " + e.n.defer + " bills", tax(e.defer)], ["RCM (books) · " + e.n.rcm + " bills", tax(e.rcmBooks)]]
        .map(([k, v]) => '<span class="pill">' + esc(k) + ": <b>" + money(v) + "</b></span>").join(" ") + "</div>";
  }

  function renderDecide() {
    const sec = $("#wbDecide");
    sec.hidden = !W.B.R;
    if (!W.B.R) return;
    renderTotals();
    const F = [["decide", "ITC choice wale"], ["changed", "Staff ne badle"], ["inel", "Ineligible"], ["defer", "Defer"], ["rcm", "RCM"], ["all", "Sab"]];
    part("filters").innerHTML = F.map(([k, l]) => '<button type="button" class="chip" data-fk="' + k + '" aria-pressed="' + (filter.f === k) + '">' + l + "</button>").join("") +
      '<input type="text" data-q placeholder="Supplier / GSTIN / invoice" value="' + esc(filter.q) + '">' +
      (C.mode === "edit" && !C.view.tool.finalisedAt ? ' <label class="muted">Dikh rahe sab ko: <select data-edit data-bulk><option value="">—</option><option value="take">Take ITC</option><option value="inel">Ineligible</option><option value="defer">Defer</option><option value="reset">Suggestion par wapas</option></select></label>' : "");
    part("filters").querySelectorAll("[data-fk]").forEach((x) => (x.onclick = () => { filter.f = x.dataset.fk; renderDecide(); }));
    part("filters").querySelector("[data-q]").oninput = (ev) => { filter.q = ev.target.value; drawRows(); };
    const bulk = part("filters").querySelector("[data-bulk]");
    if (bulk) bulk.onchange = () => {
      shown().forEach((i) => {
        if (i.fixed) return;
        if (bulk.value === "reset") delete dec[i.key];
        else if (bulk.value) dec[i.key] = Object.assign({}, dec[i.key], { itc: bulk.value });
      });
      bulk.value = "";
      afterDecision();
    };
    drawRows();
  }
  function shown() {
    const q = filter.q.toLowerCase();
    return infos().filter((i) => {
      const c = choiceOf(i);
      const ok = filter.f === "all" || (filter.f === "decide" && !i.fixed) || (filter.f === "changed" && changedByStaff(i)) ||
        (filter.f === "inel" && c.itc === "inel") || (filter.f === "defer" && c.itc === "defer") || (filter.f === "rcm" && c.rcm);
      return ok && (!q || [i.r.name, i.r.gstin, i.r.twoBNo, i.r.bookNo].some((x) => String(x || "").toLowerCase().includes(q)));
    });
  }
  function drawRows() {
    const list = shown();
    const edit = C.mode === "edit" && !C.view.tool.finalisedAt;
    const rows = list.slice(0, 400).map((i, n) => {
      const c = choiceOf(i);
      const itc = i.fixed
        ? '<span class="muted">' + esc(i.fixed) + "</span>"
        : '<select data-edit data-itc="' + n + '"' + (edit ? "" : " disabled") + ">" + Object.keys(ITC).map((k) => '<option value="' + k + '"' + (c.itc === k ? " selected" : "") + ">" + ITC[k] + "</option>").join("") + "</select>" +
          (c.itc !== i.sugItc ? ' <span class="pill">badla</span>' : "");
      const rcm = i.rcmFixed ? '<span class="pill">RCM (2B)</span>' : i.has2B ? "" :
        '<label><input type="checkbox" data-edit data-rcm="' + n + '"' + (c.rcm ? " checked" : "") + (edit ? "" : " disabled") + "> RCM</label>";
      const t = i.has2B ? g(i.r) : b(i.r);
      return "<tr><td>" + esc(i.r.name || "") + '<br><span class="muted">' + esc(i.r.gstin || "GSTIN blank") + "</span></td><td>" + esc(i.has2B ? i.r.twoBNo : i.r.bookNo) +
        '<br><span class="muted">' + esc(dateText(i.has2B ? i.r.twoBDate : i.r.bookDate)) + "</span></td><td>" + esc(i.r.status) + '<br><span class="muted">' + esc(i.r.sec || "Books") + '</span></td><td class="n">' + money(tax(t)) +
        "</td><td>" + itc + "</td><td>" + rcm + '</td><td class="muted">' + esc(i.why) + "</td></tr>";
    });
    part("table").innerHTML = '<table><thead><tr><th>Supplier</th><th>Invoice</th><th>Status</th><th class="n">Tax</th><th>ITC</th><th>RCM</th><th>Suggestion kyun</th></tr></thead><tbody>' + rows.join("") + "</tbody></table>";
    part("count").textContent = list.length > 400 ? "Pehli 400 dikh rahi hain, kul " + list.length + ". Filter / search se baaki." : list.length + " bill(s)";
    part("table").querySelectorAll("[data-itc]").forEach((s) => (s.onchange = () => {
      const i = list[+s.dataset.itc];
      dec[i.key] = Object.assign({}, dec[i.key], { itc: s.value });
      if (s.value === i.sugItc && dec[i.key].rcm === undefined) delete dec[i.key];
      afterDecision();
    }));
    part("table").querySelectorAll("[data-rcm]").forEach((x) => (x.onchange = () => {
      const i = list[+x.dataset.rcm];
      dec[i.key] = Object.assign({}, dec[i.key], { rcm: x.checked });
      if (x.checked === i.sugRcm && !dec[i.key].itc) delete dec[i.key];
      afterDecision();
    }));
  }
  function afterDecision() {
    renderTotals();
    drawRows();
    renderFinal();
    C.changed(true);
  }

  // ─── Lists and sending ─────────────────────────────────────────────────────
  const LISTS = {
    TO_ENTER: { title: "2B me hai, books me nahi: Tally me entry karni hai", status: ["In 2B, not in Books"], side: "2B" },
    NOT_IN_2B: { title: "Books me hai, 2B me nahi: supplier ne GSTR-1 me nahi dikhaya", status: ["In Books, not in 2B"], side: "books" },
  };
  const listRows = (k) => (W.B.R ? W.B.R.rows.filter((r) => LISTS[k].status.includes(r.status)) : []);
  const billOf = (r, side) => {
    const t = side === "2B" ? g(r) : b(r);
    return { supplier: r.name || "", gstin: r.gstin || "", no: side === "2B" ? r.twoBNo : r.bookNo, date: side === "2B" ? r.twoBDate : r.bookDate, taxable: +(side === "2B" ? r.gTaxable : r.bTaxable) || 0, I: t.I, C: t.C, S: t.S };
  };
  const month = () => C.view.tool.period;
  function excel(k, rows) {
    const side = LISTS[k].side;
    const aoa = [["Supplier", "GSTIN", "Invoice no.", "Date", "Taxable", "IGST", "CGST", "SGST", "Total tax"]];
    rows.forEach((r) => { const x = billOf(r, side); aoa.push([x.supplier, x.gstin, x.no, dateText(x.date), x.taxable, x.I, x.C, x.S, x.I + x.C + x.S]); });
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 34 }, { wch: 17 }, { wch: 18 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 13 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, k === "TO_ENTER" ? "To enter in Tally" : "Not in GSTR-2B");
    return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
  }
  const fileName = (k, who) => (k === "TO_ENTER" ? "Bills to enter" : "Bills not in GSTR-2B") + " - " + (who || C.view.client.name).replace(/[^\w\- ]+/g, "").trim() + " - " + month() + ".xlsx";
  function lines(k, rows, max) {
    const side = LISTS[k].side;
    const out = rows.slice(0, max).map((r, n) => { const x = billOf(r, side); return n + 1 + ". " + (x.supplier || x.gstin) + " · " + x.no + " · " + dateText(x.date) + " · Tax ₹" + money(x.I + x.C + x.S); });
    if (rows.length > max) out.push("… aur " + (rows.length - max) + " bills (poori list file me)");
    return out.join("\n");
  }
  function message(k, rows, to, supplier) {
    const n = rows.length, m = month(), client = C.view.client;
    if (to === "supplier") {
      return "Namaste " + (supplier || "") + ",\n\nAapke neeche diye invoices hamare client " + client.name + (client.gstin ? " (GSTIN " + client.gstin + ")" : "") +
        " ke GSTR-2B (" + m + ") me nahi aa rahe. Kripya inhe apne GSTR-1 me report karein, taaki unhe ITC mil sake:\n\n" + lines(k, rows, 40) + "\n\nDhanyavaad";
    }
    return k === "TO_ENTER"
      ? "Namaste " + client.name + ",\n\nGSTR-2B (" + m + ") me ye " + n + " purchase bills hain jo aapki books (Tally) me entered nahi hain. Kripya inhe Tally me enter karein:\n\n" + lines(k, rows, 40) + "\n\nDhanyavaad"
      : "Namaste " + client.name + ",\n\nYe " + n + " purchase bills aapki books me hain par supplier ne apne GSTR-1 me nahi dikhaye (GSTR-2B " + m + " me nahi hain). Inka ITC tab tak nahi milega. Supplier se baat karke agle GSTR-1 me dikhwayein:\n\n" + lines(k, rows, 40) + "\n\nDhanyavaad";
  }
  const toBase64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };

  async function send(k, channel, to, supplier, btn, contact) {
    const rows = supplier ? listRows(k).filter((r) => r.gstin === supplier.gstin) : listRows(k);
    if (!rows.length) return;
    btn.disabled = true;
    const msg = part("lists").querySelector("[data-msg]");
    try {
      const body = {
        channel, to, list: k,
        subject: (k === "TO_ENTER" ? "Bills to enter in Tally" : "Bills not in GSTR-2B") + " - " + month() + " - " + C.view.client.name,
        text: message(k, rows, to, supplier && supplier.name),
        ...(supplier && { gstin: supplier.gstin, supplierName: supplier.name, phone: contact.phone, email: contact.email }),
        ...(channel !== "whatsapp" && { file: { name: fileName(k, supplier && supplier.name), base64: toBase64(excel(k, rows)) } }),
      };
      const r = await C.api(body, "/send");
      if (r.url) window.open(r.url, "_blank", "noopener");
      msg.innerHTML = '<div class="wb-note ok">' + (r.url ? "WhatsApp khul gaya: Send dabayein." : r.desk ? "Desk (" + esc(r.desk) + ") ko bhej diya." : "Email bhej diya: " + esc((r.sentTo || []).join(", "))) + "</div>";
    } catch (e) {
      msg.innerHTML = '<div class="wb-note bad">Nahi gaya: ' + esc(e.message) + "</div>";
    }
    btn.disabled = false;
  }

  function renderLists() {
    const sec = $("#wbLists");
    sec.hidden = !W.B.R;
    if (!W.B.R) return;
    const S = C.view.send; // null in training
    const known = new Map(((S && S.suppliers) || []).map((s) => [s.gstin, s]));
    let h = '<div data-msg></div>' + (S ? "" : '<div class="wb-note info">Training: lists sirf download honge, kisi ko bheje nahi jaate.</div>');
    Object.keys(LISTS).forEach((k) => {
      const rows = listRows(k), side = LISTS[k].side;
      const t = rows.reduce((a, r) => a + tax(side === "2B" ? g(r) : b(r)), 0);
      h += "<h3>" + esc(LISTS[k].title) + " · " + rows.length + " bills · tax " + money(t) + '</h3><div class="row"><button type="button" data-dl="' + k + '"' + (rows.length ? "" : " disabled") + ">Download Excel</button>" +
        (S ? '<button type="button" data-send="' + k + '|email|client"' + (rows.length && S.clientEmail ? "" : " disabled") + ">Email to client</button>" +
          '<button type="button" data-send="' + k + '|whatsapp|client"' + (rows.length ? "" : " disabled") + ">WhatsApp to client</button>" +
          (S.desk ? '<button type="button" data-send="' + k + '|desk|client"' + (rows.length ? "" : " disabled") + ">Push to Desk (" + esc(S.desk) + ")</button>" : "") : "") + "</div>";
      if (k === "NOT_IN_2B" && rows.length && S) {
        const sup = new Map();
        rows.forEach((r) => { if (!r.gstin) return; const s = sup.get(r.gstin) || { gstin: r.gstin, name: r.name, n: 0, tax: 0 }; s.n++; s.tax += tax(b(r)); sup.set(r.gstin, s); });
        h += '<p class="muted">Supplier ko seedha: number / email ek baar likho, agli baar yaad rahega.</p><div class="scroll"><table><thead><tr><th>Supplier</th><th class="n">Bills</th><th class="n">Tax</th><th>WhatsApp no.</th><th>Email</th><th></th></tr></thead><tbody>' +
          [...sup.values()].sort((a, z) => z.tax - a.tax).map((s, n) => {
            const c = known.get(s.gstin) || {};
            return "<tr><td>" + esc(s.name || "") + '<br><span class="muted">' + esc(s.gstin) + '</span></td><td class="n">' + s.n + '</td><td class="n">' + money(s.tax) +
              '</td><td><input type="tel" data-ph="' + n + '" value="' + esc(c.phone || "") + '" size="12"></td><td><input type="email" data-em="' + n + '" value="' + esc(c.email || "") + '" size="20"></td>' +
              '<td><button type="button" data-sup="' + n + '|whatsapp">WhatsApp</button> <button type="button" data-sup="' + n + '|email">Email</button></td></tr>';
          }).join("") + "</tbody></table></div>";
        sec._sup = [...sup.values()].sort((a, z) => z.tax - a.tax);
      }
    });
    part("lists").innerHTML = h;
    part("lists").querySelectorAll("[data-dl]").forEach((x) => (x.onclick = () => W.saveFile(fileName(x.dataset.dl), excel(x.dataset.dl, listRows(x.dataset.dl)), part("lists").querySelector("[data-msg]"))));
    part("lists").querySelectorAll("[data-send]").forEach((x) => (x.onclick = () => { const [k, ch, to] = x.dataset.send.split("|"); send(k, ch, to, null, x); }));
    part("lists").querySelectorAll("[data-sup]").forEach((x) => (x.onclick = () => {
      const [n, ch] = x.dataset.sup.split("|");
      const s = sec._sup[+n];
      send("NOT_IN_2B", ch, "supplier", s, x, { phone: part("lists").querySelector('[data-ph="' + n + '"]').value.trim(), email: part("lists").querySelector('[data-em="' + n + '"]').value.trim() });
    }));
  }

  // ─── Finalise ──────────────────────────────────────────────────────────────
  function renderFinal() {
    const sec = $("#wbFinal");
    sec.hidden = !W.B.R;
    if (!W.B.R) return;
    const e = effects(), t = C.view.tool;
    const row = (l, v) => "<tr><td>" + l + '</td><td class="n">' + money(v.I) + '</td><td class="n">' + money(v.C) + '</td><td class="n">' + money(v.S) + "</td></tr>";
    let h = '<table style="max-width:640px"><thead><tr><th>GSTR-3B me jaayega</th><th class="n">IGST</th><th class="n">CGST</th><th class="n">SGST</th></tr></thead><tbody>' +
      row("ITC liya (2B se, 3B khud lega)", e.take) + row("4B(1) Ineligible", e.inel) + row("4B(2) Deferred", e.defer) + row("Other RCM (books, taxable " + money(e.rcmBooks.taxable) + ")", e.rcmBooks) + "</tbody></table>";
    if (t.finalisedAt) {
      h += '<div class="wb-note ok" style="margin-top:8px">Finalised ' + (t.finalisedBy ? "by " + esc(t.finalisedBy) + " " : "") + "on " + esc(C.when(t.finalisedAt)) + ". GSTR-3B isi se bharega, aur client ke bills record me jod diya.</div>";
      if (C.mode === "edit") h += '<div class="row"><button type="button" data-unfinal>Badlav karna hai (un-finalise)</button></div>';
    } else if (C.mode === "edit") {
      h += '<div class="row"><button type="button" class="primary" data-finalise>Finalise 2B → GSTR-3B</button><span class="muted">Client ke bills record me bhi jud jaayega: Tally me entry wale aur 2B me nahi wale bills, aur defer kiya ITC.</span></div>';
    }
    h += "<div data-fmsg></div>";
    part("final").innerHTML = h;
    const fin = part("final").querySelector("[data-finalise]");
    if (fin) fin.onclick = () => finalise(fin);
    const un = part("final").querySelector("[data-unfinal]");
    if (un) un.onclick = async () => {
      un.disabled = true;
      try { await C.api({ action: "unfinalise" }); location.reload(); } catch (err) { part("final").querySelector("[data-fmsg]").innerHTML = '<div class="wb-note bad">' + esc(err.message) + "</div>"; un.disabled = false; }
    };
  }

  async function finalise(btn) {
    const fmsg = part("final").querySelector("[data-fmsg]");
    if (C.pendingUploads) { fmsg.innerHTML = '<div class="wb-note">Files abhi save ho rahi hain, thodi der me dobara dabayein.</div>'; return; }
    btn.disabled = true;
    fmsg.innerHTML = '<div class="wb-note info">Finalise ho raha hai…</div>';
    try {
      const R = W.B.R, e = effects(), all = infos();
      const bill = (r, side) => { const x = billOf(r, side); return { key: keyOf(r.gstin, r.kind, x.no), gstin: x.gstin || "-", supplier: x.supplier || null, kind: r.kind, no: String(x.no || "-"), date: isoOf(x.date), taxable: x.taxable, I: x.I, C: x.C, S: x.S, X: 0 }; };
      const track = {
        toEnter: listRows("TO_ENTER").map((r) => bill(r, "2B")),
        notIn2B: listRows("NOT_IN_2B").map((r) => bill(r, "books")),
        deferred: all.filter((i) => choiceOf(i).itc === "defer").map((i) => bill(i.r, "2B")),
        booksKeys: R.rows.filter((r) => r.bookNo !== null && r.bookNo !== undefined).map((r) => keyOf(r.gstin, r.kind, r.bookNo)),
        twoBKeys: R.rows.filter((r) => r.twoBNo !== null && r.twoBNo !== undefined).map((r) => keyOf(r.gstin, r.kind, r.twoBNo)),
      };
      const picked = all.filter((i) => { const c = choiceOf(i); return (c.itc && c.itc !== "take") || (!i.has2B && c.rcm); }).map((i) => {
        const c = choiceOf(i), t = i.has2B ? g(i.r) : b(i.r);
        return { itc: c.itc, rcm: !!c.rcm, gstin: i.r.gstin, supplier: i.r.name, no: i.has2B ? i.r.twoBNo : i.r.bookNo, taxable: +(i.has2B ? i.r.gTaxable : i.r.bTaxable) || 0, I: t.I, C: t.C, S: t.S, staff: changedByStaff(i) };
      });
      const summary = {
        month: C.view.tool.returnMonth, party: $("#pName").value || C.view.client.name, counts: R.count, rows: R.rows.length,
        itc: { take: e.take, inel: e.inel, defer: e.defer }, rcmBooks: e.rcmBooks, n: e.n,
        toEnter: { n: track.toEnter.length, tax: track.toEnter.reduce((a, x) => a + x.I + x.C + x.S, 0) },
        notIn2B: { n: track.notIn2B.length, tax: track.notIn2B.reduce((a, x) => a + x.I + x.C + x.S, 0) },
        picked,
      };
      await C.saveWorking({ v: 1, version: C.PAGE_VERSION, R: { rows: R.rows, suppliers: R.suppliers, count: R.count, taxBooksOnly: R.taxBooksOnly, tax2BOnly: R.tax2BOnly, totBooks: R.totBooks, tot2B: R.tot2B, warns: R.warns || [] }, dec }, summary);
      const r = await C.api({ action: "finalise", summary, track });
      C.view.tool.finalisedAt = r.finalisedAt;
      C.view.tool.finalisedBy = r.finalisedBy;
      await C.save();
      renderAll();
      const rec = r.record;
      if (rec && rec.added) fmsg.innerHTML = '<div class="wb-note ok">Bills record: ' + rec.added.toEnter + " naye Tally entry wale, " + rec.added.notIn2B + " naye 2B me nahi wale, " + rec.added.deferred + " deferred. Pichhle jo ab mil gaye: " + rec.closed.entered + " entered, " + rec.closed.reported + " 2B me aa gaye.</div>";
      lockForFinal();
    } catch (err) {
      fmsg.innerHTML = '<div class="wb-note bad">Finalise nahi hua: ' + esc(err.message) + "</div>";
      btn.disabled = false;
    }
  }
  // Finalised: the inputs stay as they are until un-finalised
  function lockForFinal() {
    if (!C.view.tool.finalisedAt) return;
    document.querySelectorAll(LOCKED).forEach((e) => (e.disabled = true));
    document.body.classList.add("wb-ro");
  }

  function renderAll() { renderDecide(); renderLists(); renderFinal(); }

  // ─── Saving and reopening ──────────────────────────────────────────────────
  const LOCKED = "#pName,#pPeriod,#tol,#stepFiles input,#stepFiles select,#btnRecon,.flist button,label.drop input,.wb-x [data-edit]";
  function mapOf(it) {
    const R = it.cfg;
    return R ? { sheet: R.sheet, hdr: R.hdr, cols: R.cols.map((c) => [c.index, c.role]) } : null;
  }
  function applyMap(it, m) {
    const R = it.cfg;
    if (!R || !m) return;
    if (m.sheet && m.sheet !== R.sheet && it.wb.SheetNames.includes(m.sheet)) { R.sheet = m.sheet; R.rows = GST.aoa(it.wb, R.sheet); }
    R.hdr = m.hdr;
    R.cols = G3.classifyBooks(R.rows, R.hdr);
    (m.cols || []).forEach(([i, role]) => { const c = R.cols.find((x) => x.index === i); if (c) c.role = role; });
  }
  const adapter = {
    single: new Set(),
    locked: LOCKED,
    pageFor: (v) => (/^gstr2b-v\d+$/.test(v) ? "/gst-tools/" + v + ".html" : null),
    collect() {
      const files = [];
      W.ST.books.forEach((it) => { const id = C.fileIds.get(it); if (id) files.push({ id, slot: "books", map: mapOf(it) }); });
      W.ST.tbB.forEach((it) => { const id = C.fileIds.get(it); if (id) files.push({ id, slot: "tbB" }); });
      return { v: 1, party: $("#pName").value, period: $("#pPeriod").value, tol: $("#tol").value, files, reconciled: !!W.B.R, dec };
    },
    async prefill() {
      $("#pName").value = C.view.client.name;
      $("#pPeriod").value = C.view.tool.returnMonth;
      W.ctx();
    },
    async restore(s) {
      const byId = new Map(C.view.files.map((f) => [f.id, f]));
      $("#pName").value = s.party || C.view.client.name;
      $("#pPeriod").value = s.period || C.view.tool.returnMonth;
      if (s.tol !== undefined && s.tol !== null) $("#tol").value = s.tol;
      dec = s.dec || {};
      const problems = [];
      C.status("Saved files khul rahi hain…");
      for (const f of s.files || []) {
        const meta = byId.get(f.id);
        if (!meta) continue;
        try {
          const file = await C.fetchFile(meta);
          await W.onFiles(f.slot, [file]);
          if (f.map) { const it = W.ST.books.find((x) => C.fileIds.get(x) === f.id); if (it) applyMap(it, f.map); }
        } catch (e) { problems.push(e.message); }
      }
      W.renderBookMaps();
      W.afterChange("books");
      if (s.reconciled && !$("#btnRecon").disabled) {
        C.status("Dobara reconcile ho raha hai…");
        $("#btnRecon").click();
        await C.until(() => W.B.R || $("#reconMsg .msg"), 120000);
      }
      renderAll();
      if (problems.length) C.note("Kuch saved files nahi khuli: " + esc(problems.join("; ")), "bad");
    },
    afterOpen() { lockForFinal(); },
    onProcessed() { renderAll(); C.changed(true); },
    onReadOnly() { renderAll(); },
    async showFinal() {
      $("#stepFiles").hidden = true;
      if (!C.view.working) {
        C.note("Is mahine ka GSTR-3B file ho chuka hai. Workbench me koi reconciliation finalise nahi hua tha.", "info");
        return;
      }
      C.note("Is mahine ka GSTR-3B file ho chuka hai: neeche finalised reconciliation hai, sirf dekhne aur download ke liye.", "info");
      const w = await C.loadWorking();
      dec = w.dec || {};
      W.B.R = w.R;
      $("#stepRecon").hidden = false;
      W.renderB(w.R);
      renderAll();
    },
  };
  B.start(adapter);
})();
