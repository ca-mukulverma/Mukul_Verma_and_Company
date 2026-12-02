// City Motors portal (no build step; plain browser JavaScript)

const $app = document.getElementById("app");
const $status = document.getElementById("status");

// ─── Helpers ────────────────────────────────────────────────────────────────

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const nf = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const inr = (n) => (n == null ? "—" : `₹${nf.format(Math.round(n))}`);
const num = (n) => (n == null ? "—" : nf.format(Math.round(n)));
function short(n) {
  if (n == null) return "—";
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(2)} L`;
  if (a >= 1e3) return `${sign}₹${(a / 1e3).toFixed(1)} K`;
  return `${sign}₹${Math.round(a)}`;
}
const drcr = (n) => (Math.abs(n) < 0.5 ? "0" : `${num(Math.abs(n))} ${n > 0 ? "Dr" : "Cr"}`);
const pctTxt = (p) => (p == null ? "—" : `${p.toFixed(1)}%`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dt = (iso) => (iso ? `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : "—");
const dtShort = (iso) => (iso ? `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}` : "—");
const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(2, 4)}`;
const DAY = 86_400_000;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m 1..12
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
function ago(isoTime) {
  if (!isoTime) return "never";
  const mins = Math.round((Date.now() - Date.parse(isoTime)) / 60000);
  const t = new Date(isoTime).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  if (mins < 1) return `${t} (just now)`;
  if (mins < 60) return `${t} (${mins} min ago)`;
  return t;
}

// Achievement against how much of the period has gone by
function paceClass(pct, timeGone) {
  if (pct == null) return "muted";
  const need = Math.max(timeGone, 1);
  if (pct >= need) return "good";
  if (pct >= need * 0.85) return "warn";
  return "bad";
}
function bar(pct, timeGone) {
  if (pct == null) return "";
  return `<div class="bar"><i class="${paceClass(pct, timeGone)}" style="width:${Math.min(100, pct)}%"></i>${timeGone < 100 ? `<b style="left:${timeGone}%" title="${timeGone}% of the period gone"></b>` : ""}</div>`;
}

let toastTimer;
function toast(msg) {
  document.querySelector(".toast")?.remove();
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 2600);
}

async function api(path, options) {
  const res = await fetch(path, options && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(options) });
  if (res.status === 401) {
    renderLogin();
    throw new Error("login");
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// "24.5L", "1.2cr", "250000", "2,50,000" -> number
function parseAmount(text) {
  const t = String(text).trim().toLowerCase().replace(/[,₹\s]/g, "");
  if (!t) return null;
  const m = /^(\d+(?:\.\d+)?)(l|lac|lakh|lakhs|cr|crore|k)?$/.exec(t);
  if (!m) return NaN;
  const mult = { l: 1e5, lac: 1e5, lakh: 1e5, lakhs: 1e5, cr: 1e7, crore: 1e7, k: 1e3 }[m[2]] ?? 1;
  return Math.round(Number(m[1]) * mult);
}

// ─── Route and period (kept in the address, so a page can be bookmarked) ────

function route() {
  const [path, query = ""] = location.hash.replace(/^#/, "").split("?");
  return { path: path || "/", q: new URLSearchParams(query) };
}
function go(path, params) {
  const q = new URLSearchParams(params);
  for (const [k, v] of [...q]) if (v == null || v === "") q.delete(k);
  location.hash = `#${path}${q.toString() ? `?${q}` : ""}`;
}

let today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

const PERIODS = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
  ["quarter", "Quarter"],
  ["fy", "Year"],
  ["custom", "Dates"],
];

function periodOf(q) {
  const p = PERIODS.some(([k]) => k === q.get("p")) ? q.get("p") : "month";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(q.get("d") ?? "") ? q.get("d") : today;
  const [y, m] = d.split("-").map(Number);
  let from, to, label;
  if (p === "day") {
    from = to = d;
    label = `${DAYS[new Date(d).getUTCDay()]}, ${dt(d)}`;
  } else if (p === "week") {
    from = addDays(d, -((new Date(d).getUTCDay() + 6) % 7));
    to = addDays(from, 6);
    label = `${dtShort(from)} – ${dt(to)}`;
  } else if (p === "month") {
    from = ymd(y, m, 1);
    to = ymd(y, m, lastDay(y, m));
    label = `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m - 1]} ${y}`;
  } else if (p === "quarter") {
    const qm = Math.floor((m - 1) / 3) * 3 + 1;
    from = ymd(y, qm, 1);
    to = ymd(y, qm + 2, lastDay(y, qm + 2));
    label = `${MONTHS[qm - 1]}–${MONTHS[qm + 1]} ${y}`;
  } else if (p === "fy") {
    const fy = m >= 4 ? y : y - 1;
    from = ymd(fy, 4, 1);
    to = ymd(fy + 1, 3, 31);
    label = `FY ${fy}-${String(fy + 1).slice(2)}`;
  } else {
    from = /^\d{4}-\d{2}-\d{2}$/.test(q.get("from") ?? "") ? q.get("from") : ymd(y, m, 1);
    to = /^\d{4}-\d{2}-\d{2}$/.test(q.get("to") ?? "") ? q.get("to") : today;
    label = `${dt(from)} – ${dt(to)}`;
  }
  return { p, d, from, to, label };
}

function stepDate(per, dir) {
  const [y, m, dd] = per.d.split("-").map(Number);
  if (per.p === "day") return addDays(per.d, dir);
  if (per.p === "week") return addDays(per.d, 7 * dir);
  const months = per.p === "month" ? 1 : per.p === "quarter" ? 3 : 12;
  let mm = m - 1 + dir * months;
  const yy = y + Math.floor(mm / 12);
  mm = ((mm % 12) + 12) % 12;
  return ymd(yy, mm + 1, Math.min(dd, lastDay(yy, mm + 1)));
}

function periodBar(per, extraParams, extraHtml = "") {
  const r = route();
  const keep = Object.fromEntries(r.q);
  const link = (params) => `#${r.path}?${new URLSearchParams(Object.fromEntries(Object.entries({ ...keep, ...extraParams, ...params }).filter(([, v]) => v != null && v !== "")))}`;
  return `<div class="toolbar">
    <div class="seg">${PERIODS.map(([k, l]) => `<button class="${per.p === k ? "on" : ""}" data-href="${esc(link({ p: k, from: k === "custom" ? per.from : "", to: k === "custom" ? per.to : "" }))}">${l}</button>`).join("")}</div>
    ${
      per.p === "custom"
        ? `<input type="date" id="cFrom" value="${per.from}"> to <input type="date" id="cTo" value="${per.to}"> <button class="btn" id="cGo">Show</button>`
        : `<div class="stepper"><button data-href="${esc(link({ d: stepDate(per, -1) }))}" title="Before">‹</button><span class="label">${esc(per.label)}</span><button data-href="${esc(link({ d: stepDate(per, 1) }))}" title="After">›</button></div>
           ${per.from <= today && today <= per.to ? "" : `<button class="btn small" data-href="${esc(link({ d: today }))}">Today</button>`}`
    }
    ${extraHtml}
  </div>`;
}

function wirePeriodBar() {
  $app.querySelectorAll("[data-href]").forEach((b) => b.addEventListener("click", () => (location.hash = b.dataset.href)));
  document.getElementById("cGo")?.addEventListener("click", () => {
    const r = route();
    go(r.path, { ...Object.fromEntries(r.q), p: "custom", from: document.getElementById("cFrom").value, to: document.getElementById("cTo").value });
  });
}

const periodParams = (per) => (per.p === "custom" ? { p: "custom", from: per.from, to: per.to } : { p: per.p, d: per.d });

// ─── Sortable table ─────────────────────────────────────────────────────────

// columns: [{ key, label, val(row) (for sorting), html(row), left, title }]
function table(el, { columns, rows, sort, onRow, foot, group, empty = "Nothing here for this period" }) {
  let state = { ...sort };
  function render() {
    const sorted = [...rows];
    const col = columns.find((c) => c.key === state.key);
    if (col) {
      const v = col.val ?? ((r) => r[col.key]);
      sorted.sort((a, b) => {
        const x = v(a);
        const y = v(b);
        const c = typeof x === "string" || typeof y === "string" ? String(x ?? "").localeCompare(String(y ?? "")) : (x ?? -Infinity) - (y ?? -Infinity);
        return state.dir === "asc" ? c : -c;
      });
    }
    let body = "";
    let lastGroup;
    sorted.forEach((r, i) => {
      if (group && !col?.noGroup) {
        const g = group(r);
        if (g !== lastGroup && state.key === sort.key) {
          body += `<tr class="group"><td colspan="${columns.length}">${esc(g)}</td></tr>`;
          lastGroup = g;
        }
      }
      body += `<tr class="${onRow ? "click" : ""}" data-i="${rows.indexOf(r)}">${columns.map((c) => `<td class="${c.left ? "l" : ""} ${c.cls ? c.cls(r) : ""}">${c.html ? c.html(r) : esc(r[c.key])}</td>`).join("")}</tr>`;
    });
    el.innerHTML = `<div class="tbl-wrap"><table>
      <thead><tr>${columns.map((c) => `<th class="${c.left ? "l" : ""} ${c.nosort ? "nosort" : ""}" data-k="${c.key}" title="${esc(c.title ?? "")}">${c.label}${state.key === c.key ? (state.dir === "asc" ? " ▲" : " ▼") : ""}</th>`).join("")}</tr></thead>
      <tbody>${body || `<tr><td colspan="${columns.length}" class="empty">${empty}</td></tr>`}</tbody>
      ${foot ? `<tfoot><tr>${foot}</tr></tfoot>` : ""}
    </table></div>`;
    el.querySelectorAll("th[data-k]").forEach((th) =>
      th.addEventListener("click", () => {
        const c = columns.find((x) => x.key === th.dataset.k);
        if (c.nosort) return;
        state = { key: c.key, dir: state.key === c.key && state.dir === "desc" ? "asc" : c.left ? "asc" : "desc" };
        render();
      })
    );
    if (onRow) el.querySelectorAll("tbody tr.click").forEach((tr) => tr.addEventListener("click", () => onRow(rows[Number(tr.dataset.i)])));
  }
  render();
}

// ─── Chart: sales and recovery by month, with the targets ───────────────────

function trendChart(trend) {
  const W = 900;
  const H = 250;
  const L = 64;
  const B = 28;
  const T = 12;
  const top = Math.max(1, ...trend.flatMap((t) => [t.sales, t.recovery, t.salesTarget ?? 0, t.recoveryTarget ?? 0]));
  // a round step for the axis (1, 2, 2.5 or 5 x 10^n)
  const raw = top / 4;
  const p10 = 10 ** Math.floor(Math.log10(raw));
  const tickStep = [1, 2, 2.5, 5, 10].map((m) => m * p10).find((s) => s >= raw);
  const max = tickStep * Math.ceil(top / tickStep);
  const scale = (v) => ((H - B - T) * v) / max;
  const step = (W - L - 10) / trend.length;
  const bw = Math.min(26, step / 2.8);
  const ticks = Math.round(max / tickStep);
  let svg = "";
  for (let i = 0; i <= ticks; i++) {
    const v = (max * i) / ticks;
    const y = H - B - scale(v);
    svg += `<line x1="${L}" x2="${W - 6}" y1="${y}" y2="${y}" stroke="#e3e7ed"/><text x="${L - 6}" y="${y + 4}" text-anchor="end" font-size="11" fill="#66717f">${esc(short(v).replace("₹", "").replace(/\.0+ /, " ").replace(/(\.\d)0 /, "$1 "))}</text>`;
  }
  trend.forEach((t, i) => {
    const x = L + i * step + step / 2;
    const sx = x - bw - 1;
    const rx = x + 1;
    svg += `<rect x="${sx}" y="${H - B - scale(t.sales)}" width="${bw}" height="${scale(t.sales)}" fill="var(--sales)" rx="2"><title>${monthName(t.month)} sales ${inr(t.sales)}${t.salesTarget ? ` (target ${inr(t.salesTarget)})` : ""}</title></rect>`;
    svg += `<rect x="${rx}" y="${H - B - scale(t.recovery)}" width="${bw}" height="${scale(t.recovery)}" fill="var(--recovery)" rx="2"><title>${monthName(t.month)} recovery ${inr(t.recovery)}${t.recoveryTarget ? ` (target ${inr(t.recoveryTarget)})` : ""}</title></rect>`;
    if (t.salesTarget) svg += `<line x1="${sx - 2}" x2="${sx + bw + 2}" y1="${H - B - scale(t.salesTarget)}" y2="${H - B - scale(t.salesTarget)}" stroke="#17202c" stroke-width="2.5"/>`;
    if (t.recoveryTarget) svg += `<line x1="${rx - 2}" x2="${rx + bw + 2}" y1="${H - B - scale(t.recoveryTarget)}" y2="${H - B - scale(t.recoveryTarget)}" stroke="#17202c" stroke-width="2.5" stroke-dasharray="3 2"/>`;
    svg += `<text x="${x}" y="${H - 9}" text-anchor="middle" font-size="11" fill="#66717f">${monthName(t.month)}</text>`;
  });
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Sales and recovery by month">${svg}</svg>
    <div class="legend"><span><i style="background:var(--sales)"></i>Net sales</span><span><i style="background:var(--recovery)"></i>Recovery</span><span>▬ sales target</span><span>┅ recovery target</span></div></div>`;
}

// ─── Status (top right) ─────────────────────────────────────────────────────

let statusTimer;
let waitingSince = 0;
async function refreshStatus() {
  clearTimeout(statusTimer);
  let st;
  try {
    st = await api("/api/status");
  } catch {
    return;
  }
  today = st.today;
  const pc = st.tallyPc;
  const waiting = st.source === "tally" && pc.refreshRequested;
  $status.innerHTML =
    (st.source === "demo" ? `<span class="demo-badge" title="Made-up figures. They are replaced by Tally's once the Tally PC is connected (Settings).">DEMO DATA</span>` : "") +
    st.branches
      .map((b) => {
        const cls = b.ok === false ? "bad" : b.readAt ? "ok" : "";
        const text = b.ok === false ? `${b.label}: update failed` : `${b.label}: ${b.readAt ? ago(b.readAt) : "no data"}`;
        return `<span class="pill ${cls}" title="${esc(b.error ?? `Tally data of ${b.name} as of ${b.readAt ?? "—"}`)}"><span class="dot"></span>${esc(text)}</span>`;
      })
      .join("") +
    (waiting ? `<span class="pill run" title="In office hours (${st.hours.from}–${st.hours.to}) the Tally PC picks this up ${st.quickChecks ? "within a minute" : `within ${st.checkEvery} minutes`}"><span class="dot"></span>Update asked from the Tally PC</span>` : "") +
    `<button class="btn small light" id="syncNow" ${waiting ? "disabled" : ""}>Refresh now</button>` +
    (st.passwordSet ? `<button class="btn small light" id="logout" title="Log out">⎋</button>` : "");
  document.getElementById("syncNow").onclick = async () => {
    try {
      const r = await api("/api/sync", {});
      toast(r.message);
      waitingSince = Date.now();
    } catch (e) {
      toast(e.message);
    }
    await refreshStatus();
    if (st.source === "demo") render();
  };
  const lo = document.getElementById("logout");
  if (lo) lo.onclick = async () => {
    await fetch("/api/logout", { method: "POST" });
    renderLogin();
  };
  // While an update is awaited (up to 20 minutes), look once a minute; redraw when it comes
  if (st.source === "tally" && waitingSince && Date.now() - waitingSince < 20 * 60_000) {
    const before = st.branches.map((b) => `${b.readAt}${b.failedAt}`).join();
    statusTimer = setTimeout(async () => {
      const now = await refreshStatus();
      if (now && now.branches.map((b) => `${b.readAt}${b.failedAt}`).join() !== before) {
        waitingSince = 0;
        render();
      }
    }, 30_000);
  }
  return st;
}

// ─── Pages ──────────────────────────────────────────────────────────────────

function kpiCards(row, timeGone, extra = "") {
  const t = row.target;
  return `<div class="cards">
    <div class="card"><div class="k">Net sales</div><div class="v">${short(row.netSales)}</div>
      <div class="s">Target <b>${t.sales != null ? short(t.sales) : "not set"}</b>${t.salesBasis === "pro-rata" ? ' <span class="tag" title="Shared out from the month targets by days">pro-rata</span>' : ""} · <span class="pct ${paceClass(row.salesPct, timeGone)}">${pctTxt(row.salesPct)}</span></div>
      ${bar(row.salesPct, timeGone)}
      <div class="s" style="margin-top:6px">${num(row.bills)} bills${row.returns ? ` · returns ${short(row.returns)}` : ""}</div></div>
    <div class="card"><div class="k">Recovery</div><div class="v">${short(row.receipts)}</div>
      <div class="s">Target <b>${t.recovery != null ? short(t.recovery) : "not set"}</b>${t.recoveryBasis === "pro-rata" ? ' <span class="tag">pro-rata</span>' : ""} · <span class="pct ${paceClass(row.recoveryPct, timeGone)}">${pctTxt(row.recoveryPct)}</span></div>
      ${bar(row.recoveryPct, timeGone)}
      <div class="s" style="margin-top:6px">${num(row.partiesPaid)} parties paid${row.otherCr ? ` · other credits ${short(row.otherCr)}` : ""}</div></div>
    <div class="card"><div class="k">Outstanding</div><div class="v">${short(row.closing)}</div>
      <div class="s">At the start <b>${short(row.opening)}</b> → end of period</div>
      <div class="s">Over 90 days <b class="${row.age.d90 > 0 ? "bad" : ""}">${short(row.age.d90)}</b> · 61–90 <b>${short(row.age.d61_90)}</b></div></div>
    <div class="card"><div class="k">Parties</div><div class="v">${num(row.partiesBilled)} <span class="sub" style="font-size:14px">of ${num(row.parties)} billed</span></div>
      <div class="s">Last bill <b>${dt(row.lastSale)}</b></div>
      <div class="s">${timeGone < 100 ? `${timeGone}% of the period gone` : "Period complete"}</div>${extra}</div>
  </div>`;
}

const pctCell = (key, tg) => (r) => `<span class="pct ${paceClass(r[key], tg)}">${pctTxt(r[key])}</span><div class="mini">${bar(r[key], tg)}</div>`;

async function pageDashboard(q) {
  const per = periodOf(q);
  const branch = q.get("b") ?? "";
  const d = await api(`/api/overview?from=${per.from}&to=${per.to}&branch=${encodeURIComponent(branch)}`);
  const tg = d.timeGone;
  const branchSel = `<select id="branchSel"><option value="">All branches</option>${d.branches.map((b) => `<option value="${b.id}" ${b.id === branch ? "selected" : ""}>${esc(b.label)}</option>`).join("")}</select>`;
  const failed = d.branches.filter((b) => b.ok === false);
  const missing = d.branches.filter((b) => b.missingGroups?.length);

  $app.innerHTML = `
    <h1>Salesmen: targets, sales and recovery</h1>
    <div class="sub">${esc(per.label)} · sales are ${d.salesBasis === "taxable" ? "taxable value (before GST)" : "bill value with GST"}, less returns · recovery is receipts</div>
    ${periodBar(per, { b: branch }, branchSel)}
    ${failed.map((b) => `<div class="error"><b>${esc(b.label)}:</b> the last update from Tally failed: ${esc(b.error)}. Figures are as of ${ago(b.readAt)}.</div>`).join("")}
    ${missing.map((b) => `<div class="note"><b>${esc(b.label)}:</b> these groups were not found in Tally: ${esc(b.missingGroups.join(", "))}. Check the names in Settings.</div>`).join("")}
    ${kpiCards(d.total, tg)}
    ${
      d.byBranch.length > 1
        ? `<div class="grid2">${d.byBranch
            .map(
              (b) => `<div class="panel"><div class="panel-head"><h2>${esc(b.label)}</h2><span class="right"><a href="#/?${new URLSearchParams({ ...periodParams(per), b: b.id })}">Only ${esc(b.label)} →</a></span></div>
              <div class="cards" style="margin:0;grid-template-columns:repeat(3,1fr)">
                <div><div class="k sub">Sales</div><b>${short(b.netSales)}</b> <span class="pct ${paceClass(b.salesPct, tg)}">${pctTxt(b.salesPct)}</span>${bar(b.salesPct, tg)}</div>
                <div><div class="k sub">Recovery</div><b>${short(b.receipts)}</b> <span class="pct ${paceClass(b.recoveryPct, tg)}">${pctTxt(b.recoveryPct)}</span>${bar(b.recoveryPct, tg)}</div>
                <div><div class="k sub">Outstanding</div><b>${short(b.closing)}</b><div class="sub">over 90 days ${short(b.age.d90)}</div></div>
              </div></div>`
            )
            .join("")}</div>`
        : ""
    }
    <div class="panel"><div class="panel-head"><h2>Salesmen</h2><span class="sub">Click a salesman to see their parties. The black mark on a bar is how much of the period has gone by.</span></div><div id="smTable"></div></div>
    <div class="panel"><div class="panel-head"><h2>Last 12 months</h2><span class="sub">${branch ? esc(d.branches.find((b) => b.id === branch)?.label) : "All branches"}</span></div>${trendChart(d.trend)}</div>
  `;
  wirePeriodBar();
  document.getElementById("branchSel").onchange = (e) => go("/", { ...Object.fromEntries(q), b: e.target.value });

  const t = d.total;
  table(document.getElementById("smTable"), {
    rows: d.rows,
    sort: { key: "branch", dir: "asc" },
    group: (r) => r.branch,
    onRow: (r) => go("/salesman", { id: r.id, ...periodParams(per) }),
    columns: [
      { key: "name", label: "Salesman", left: true, html: (r) => `<b>${esc(r.name)}</b> <span class="tag">${esc(r.branch)}</span>`, noGroup: true },
      { key: "tSales", label: "Sales target", val: (r) => r.target.sales, html: (r) => (r.target.sales != null ? short(r.target.sales) : '<span class="muted">not set</span>'), noGroup: true },
      { key: "netSales", label: "Net sales", html: (r) => short(r.netSales), noGroup: true },
      { key: "salesPct", label: "Sales %", html: pctCell("salesPct", tg), noGroup: true },
      { key: "tRec", label: "Recovery target", val: (r) => r.target.recovery, html: (r) => (r.target.recovery != null ? short(r.target.recovery) : '<span class="muted">not set</span>'), noGroup: true },
      { key: "receipts", label: "Recovered", html: (r) => short(r.receipts), noGroup: true },
      { key: "recoveryPct", label: "Recovery %", html: pctCell("recoveryPct", tg), noGroup: true },
      { key: "closing", label: "Outstanding", html: (r) => short(r.closing), noGroup: true },
      { key: "d90", label: "Over 90 days", val: (r) => r.age.d90, html: (r) => `<span class="${r.age.d90 > 0 ? "bad" : "muted"}">${short(r.age.d90)}</span>`, noGroup: true },
      { key: "bills", label: "Bills", html: (r) => num(r.bills), noGroup: true },
      { key: "partiesBilled", label: "Parties billed", html: (r) => `${num(r.partiesBilled)} / ${num(r.parties)}`, noGroup: true },
    ],
    foot: `<td class="l">Total</td><td>${short(t.target.sales)}</td><td>${short(t.netSales)}</td><td><span class="pct ${paceClass(t.salesPct, tg)}">${pctTxt(t.salesPct)}</span></td><td>${short(t.target.recovery)}</td><td>${short(t.receipts)}</td><td><span class="pct ${paceClass(t.recoveryPct, tg)}">${pctTxt(t.recoveryPct)}</span></td><td>${short(t.closing)}</td><td>${short(t.age.d90)}</td><td>${num(t.bills)}</td><td>${num(t.partiesBilled)} / ${num(t.parties)}</td>`,
  });
}

let salesmanTab = "parties";
async function pageSalesman(q) {
  const per = periodOf(q);
  const id = q.get("id");
  const d = await api(`/api/salesman?id=${encodeURIComponent(id)}&from=${per.from}&to=${per.to}`);
  const r = d.row;
  const tg = d.timeGone;
  $app.innerHTML = `
    <div class="crumbs"><a href="#/?${new URLSearchParams({ ...periodParams(per), b: r.companyId })}">${esc(r.branch)}</a> ›</div>
    <h1>${esc(r.name)}</h1>
    <div class="sub">${esc(r.branch)} · ${num(r.parties)} parties in the ${esc(r.name)} group in Tally · ${esc(per.label)}</div>
    ${periodBar(per, { id })}
    ${kpiCards(r, tg, `<div class="s" style="margin-top:4px"><a href="#/targets?month=${per.from.slice(0, 7)}">Set targets →</a></div>`)}
    <div class="panel">
      <div class="tabs">
        <button data-tab="parties" class="${salesmanTab === "parties" ? "on" : ""}">Parties (${d.parties.length})</button>
        <button data-tab="vouchers" class="${salesmanTab === "vouchers" ? "on" : ""}">Bills and receipts (${d.vouchers.length})</button>
        <button data-tab="trend" class="${salesmanTab === "trend" ? "on" : ""}">Month by month</button>
      </div>
      <div id="tabBody"></div>
    </div>`;
  wirePeriodBar();
  $app.querySelectorAll("[data-tab]").forEach((b) =>
    b.addEventListener("click", () => {
      salesmanTab = b.dataset.tab;
      $app.querySelectorAll("[data-tab]").forEach((x) => x.classList.toggle("on", x === b));
      showTab();
    })
  );

  function showTab() {
    const el = document.getElementById("tabBody");
    if (salesmanTab === "parties") {
      el.innerHTML = `<div class="toolbar" style="margin-top:0"><input type="text" id="pSearch" placeholder="Search party…" style="min-width:240px">
        <label><input type="checkbox" id="pDue"> Only parties with dues over 90 days</label>
        <button class="btn small" id="pCsv">Download (Excel CSV)</button></div><div id="pTable"></div>`;
      const draw = () => {
        const s = document.getElementById("pSearch").value.trim().toLowerCase();
        const onlyDue = document.getElementById("pDue").checked;
        const rows = d.parties.filter((p) => (!s || p.name.toLowerCase().includes(s)) && (!onlyDue || p.age.d90 > 0));
        const sum = (k) => rows.reduce((a, p) => a + (k.includes(".") ? p.age[k.split(".")[1]] : p[k]), 0);
        table(document.getElementById("pTable"), {
          rows,
          sort: { key: "closing", dir: "desc" },
          onRow: (p) => go("/party", { s: id, name: p.name, ...periodParams(per) }),
          columns: [
            { key: "name", label: "Party", left: true, html: (p) => `${esc(p.name)}${p.subGroup ? ` <span class="tag">${esc(p.subGroup)}</span>` : ""}${p.age.d90 > 0 && (p.dueDays == null || p.dueDays > 60) ? ' <span class="tag red">chase</span>' : ""}` },
            { key: "opening", label: "Opening", html: (p) => num(p.opening) },
            { key: "netSales", label: "Sales", html: (p) => num(p.netSales) },
            { key: "receipts", label: "Received", html: (p) => num(p.receipts) },
            { key: "otherCr", label: "Other credits", title: "Credit notes, discounts, journals", val: (p) => p.otherCr + p.returns, html: (p) => num(p.otherCr + p.returns - p.otherDr) },
            { key: "closing", label: "Outstanding", html: (p) => `<b>${num(p.closing)}</b>` },
            { key: "a1", label: "0–30", val: (p) => p.age.d0_30, html: (p) => num(p.age.d0_30) },
            { key: "a2", label: "31–60", val: (p) => p.age.d31_60, html: (p) => num(p.age.d31_60) },
            { key: "a3", label: "61–90", val: (p) => p.age.d61_90, html: (p) => `<span class="${p.age.d61_90 ? "warn" : ""}">${num(p.age.d61_90)}</span>` },
            { key: "a4", label: "90+", val: (p) => p.age.d90, html: (p) => `<span class="${p.age.d90 ? "bad" : ""}">${num(p.age.d90)}</span>` },
            { key: "lastReceipt", label: "Last receipt", val: (p) => p.lastReceipt ?? "", html: (p) => (p.lastReceipt ? `${dtShort(p.lastReceipt)} <span class="muted">(${p.dueDays}d)</span>` : '<span class="muted">none</span>') },
            { key: "lastSale", label: "Last bill", val: (p) => p.lastSale ?? "", html: (p) => dtShort(p.lastSale) },
          ],
          foot: `<td class="l">Total (${rows.length})</td><td>${num(sum("opening"))}</td><td>${num(sum("netSales"))}</td><td>${num(sum("receipts"))}</td><td>${num(sum("otherCr") + sum("returns") - sum("otherDr"))}</td><td>${num(sum("closing"))}</td><td>${num(sum("age.d0_30"))}</td><td>${num(sum("age.d31_60"))}</td><td>${num(sum("age.d61_90"))}</td><td>${num(sum("age.d90"))}</td><td></td><td></td>`,
        });
      };
      draw();
      document.getElementById("pSearch").oninput = draw;
      document.getElementById("pDue").onchange = draw;
      document.getElementById("pCsv").onclick = () =>
        csv(`${r.branch} ${r.name} parties ${per.from} to ${per.to}.csv`, [
          ["Party", "Opening", "Sales", "Received", "Other credits", "Outstanding", "0-30", "31-60", "61-90", "90+", "Last receipt", "Last bill"],
          ...d.parties.map((p) => [p.name, p.opening, p.netSales, p.receipts, p.otherCr + p.returns - p.otherDr, p.closing, p.age.d0_30, p.age.d31_60, p.age.d61_90, p.age.d90, p.lastReceipt ?? "", p.lastSale ?? ""]),
        ]);
    } else if (salesmanTab === "vouchers") {
      el.innerHTML = `<div class="toolbar" style="margin-top:0"><div class="seg" id="vKind"><button data-k="" class="on">All</button><button data-k="sales">Bills</button><button data-k="receipt">Receipts</button><button data-k="other">Others</button></div></div><div id="vTable"></div>`;
      let kind = "";
      const draw = () => {
        const rows = d.vouchers.filter((v) => !kind || (kind === "other" ? v.b !== "sales" && v.b !== "receipt" : v.b === kind));
        table(document.getElementById("vTable"), {
          rows,
          sort: { key: "d", dir: "desc" },
          onRow: (v) => go("/party", { s: id, name: v.party, ...periodParams(per) }),
          columns: [
            { key: "d", label: "Date", left: true, html: (v) => dt(v.d) },
            { key: "party", label: "Party", left: true },
            { key: "t", label: "Vch type", left: true },
            { key: "n", label: "Vch no.", left: true },
            { key: "dr", label: "Debit", html: (v) => (v.dr ? num(v.dr) : "") },
            { key: "cr", label: "Credit", html: (v) => (v.cr ? num(v.cr) : "") },
            { key: "r", label: "Narration", left: true, nosort: true, cls: () => "wrap", html: (v) => esc(v.r ?? "") },
          ],
        });
      };
      draw();
      el.querySelectorAll("#vKind button").forEach((b) =>
        b.addEventListener("click", () => {
          kind = b.dataset.k;
          el.querySelectorAll("#vKind button").forEach((x) => x.classList.toggle("on", x === b));
          draw();
        })
      );
    } else {
      el.innerHTML = `${trendChart(d.trend)}<div id="mTable" style="margin-top:12px"></div>`;
      table(document.getElementById("mTable"), {
        rows: d.trend,
        sort: { key: "month", dir: "desc" },
        columns: [
          { key: "month", label: "Month", left: true, html: (m) => monthName(m.month) },
          { key: "salesTarget", label: "Sales target", html: (m) => short(m.salesTarget) },
          { key: "sales", label: "Net sales", html: (m) => short(m.sales) },
          { key: "sp", label: "Sales %", val: (m) => (m.salesTarget ? m.sales / m.salesTarget : null), html: (m) => (m.salesTarget ? `<span class="pct ${paceClass((m.sales / m.salesTarget) * 100, 100)}">${pctTxt((m.sales / m.salesTarget) * 100)}</span>` : "—") },
          { key: "recoveryTarget", label: "Recovery target", html: (m) => short(m.recoveryTarget) },
          { key: "recovery", label: "Recovered", html: (m) => short(m.recovery) },
          { key: "rp", label: "Recovery %", val: (m) => (m.recoveryTarget ? m.recovery / m.recoveryTarget : null), html: (m) => (m.recoveryTarget ? `<span class="pct ${paceClass((m.recovery / m.recoveryTarget) * 100, 100)}">${pctTxt((m.recovery / m.recoveryTarget) * 100)}</span>` : "—") },
        ],
      });
    }
  }
  showTab();
}

async function pageParty(q) {
  const per = periodOf(q);
  const sid = q.get("s");
  const name = q.get("name");
  const d = await api(`/api/party?salesman=${encodeURIComponent(sid)}&name=${encodeURIComponent(name)}&from=${per.from}&to=${per.to}`);
  const s = d.salesman;
  const a = d.age;
  $app.innerHTML = `
    <div class="crumbs"><a href="#/?${new URLSearchParams({ ...periodParams(per), b: s.companyId })}">${esc(s.branch)}</a> › <a href="#/salesman?${new URLSearchParams({ id: sid, ...periodParams(per) })}">${esc(s.name)}</a> ›</div>
    <h1>${esc(d.name)}</h1>
    <div class="sub">Ledger in ${esc(s.branch)} under ${esc(s.name)}${d.subGroup ? ` › ${esc(d.subGroup)}` : ""} · ${esc(per.label)}</div>
    ${periodBar(per, { s: sid, name }, `<button class="btn small" onclick="window.print()">Print</button><button class="btn small" id="lCsv">Download (Excel CSV)</button>`)}
    <div class="cards">
      <div class="card"><div class="k">Opening</div><div class="v">${drcr(d.opening)}</div><div class="s">on ${dt(per.from)}</div></div>
      <div class="card"><div class="k">Sales</div><div class="v">${short(d.netSales)}</div><div class="s">${num(d.bills)} bills · last bill ${dt(d.lastSale)}</div></div>
      <div class="card"><div class="k">Received</div><div class="v">${short(d.receipts)}</div><div class="s">last receipt ${dt(d.lastReceipt)}${d.dueDays != null ? ` (${d.dueDays} days)` : ""}</div></div>
      <div class="card"><div class="k">Closing</div><div class="v">${drcr(d.closing)}</div>
        <div class="s">0–30 <b>${num(a.d0_30)}</b> · 31–60 <b>${num(a.d31_60)}</b> · 61–90 <b class="${a.d61_90 ? "warn" : ""}">${num(a.d61_90)}</b> · 90+ <b class="${a.d90 ? "bad" : ""}">${num(a.d90)}</b></div>
        <div class="s">Ageing: payments taken against the oldest bills first</div></div>
    </div>
    <div class="panel"><div class="panel-head"><h2>Ledger vouchers</h2><span class="sub">As in Tally (Display › Account Books › Ledger)</span>
      <span class="right"><label class="noprint"><input type="checkbox" id="showNarr"> Narration</label></span></div>
      <div class="tbl-wrap"><table id="ledgerTbl"></table></div></div>
    <div class="panel"><div class="panel-head"><h2>Month by month</h2></div>
      <div class="tbl-wrap"><table><thead><tr><th class="l nosort">Month</th><th class="nosort">Sales</th><th class="nosort">Received</th><th class="nosort">Closing</th></tr></thead>
      <tbody>${d.months
        .slice()
        .reverse()
        .map((m) => `<tr><td class="l">${monthName(m.month)}</td><td>${num(m.sales)}</td><td>${num(m.recovery)}</td><td>${drcr(m.closing)}</td></tr>`)
        .join("")}</tbody></table></div></div>`;
  wirePeriodBar();
  const drawLedger = () => {
    const narr = document.getElementById("showNarr").checked;
    const totDr = d.entries.reduce((x, e) => x + e.dr, 0);
    const totCr = d.entries.reduce((x, e) => x + e.cr, 0);
    document.getElementById("ledgerTbl").innerHTML = `<thead><tr><th class="l nosort">Date</th><th class="l nosort">Particulars</th><th class="l nosort">Vch type</th><th class="l nosort">Vch no.</th><th class="nosort">Debit</th><th class="nosort">Credit</th><th class="nosort">Balance</th></tr></thead>
      <tbody><tr><td class="l">${dt(per.from)}</td><td class="l"><i>Opening balance</i></td><td></td><td></td><td>${d.opening > 0 ? num(d.opening) : ""}</td><td>${d.opening < 0 ? num(-d.opening) : ""}</td><td>${drcr(d.opening)}</td></tr>
      ${d.entries
        .map(
          (e) => `<tr><td class="l">${dt(e.d)}</td><td class="l">${esc(e.p)}${narr && e.r ? `<div class="muted" style="white-space:normal;font-size:12px">${esc(e.r)}</div>` : ""}</td><td class="l">${esc(e.t)}</td><td class="l">${esc(e.n)}</td><td>${e.dr ? num(e.dr) : ""}</td><td>${e.cr ? num(e.cr) : ""}</td><td>${drcr(e.bal)}</td></tr>`
        )
        .join("")}</tbody>
      <tfoot><tr><td class="l"></td><td class="l">Current total</td><td></td><td></td><td>${num(totDr)}</td><td>${num(totCr)}</td><td></td></tr>
      <tr><td class="l"></td><td class="l">Closing balance</td><td></td><td></td><td></td><td></td><td>${drcr(d.closing)}</td></tr></tfoot>`;
  };
  drawLedger();
  document.getElementById("showNarr").onchange = drawLedger;
  document.getElementById("lCsv").onclick = () =>
    csv(`${d.name} ledger ${per.from} to ${per.to}.csv`, [
      ["Date", "Particulars", "Vch type", "Vch no.", "Debit", "Credit", "Balance", "Narration"],
      [per.from, "Opening balance", "", "", d.opening > 0 ? d.opening : "", d.opening < 0 ? -d.opening : "", d.opening, ""],
      ...d.entries.map((e) => [e.d, e.p, e.t, e.n, e.dr || "", e.cr || "", e.bal, e.r ?? ""]),
      ["", "Closing balance", "", "", "", "", d.closing, ""],
    ]);
}

function csv(filename, rows) {
  const text = rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ─── Targets ────────────────────────────────────────────────────────────────

async function pageTargets(q) {
  const month = /^\d{4}-\d{2}$/.test(q.get("month") ?? "") ? q.get("month") : today.slice(0, 7);
  const d = await api(`/api/targets?month=${month}`);
  const [y, m] = month.split("-").map(Number);
  const shift = (n) => {
    let mm = m - 1 + n;
    const yy = y + Math.floor(mm / 12);
    mm = ((mm % 12) + 12) % 12;
    return `${yy}-${String(mm + 1).padStart(2, "0")}`;
  };
  const val = (v) => (v == null ? "" : String(v));
  const groups = [...new Set(d.rows.map((r) => r.branch))];

  $app.innerHTML = `
    <h1>Targets</h1>
    <div class="sub">Set each salesman's sales and recovery target for the month. Week, day and other periods use these, shared out by days, unless you set a week's own target below. Amounts can be typed as 250000, 2.5L or 1.2Cr.
    Sales targets are on ${d.salesBasis === "taxable" ? "taxable value (before GST)" : "bill value with GST"}.</div>
    <div class="toolbar">
      <div class="stepper"><button id="mPrev">‹</button><span class="label">${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m - 1]} ${y}</span><button id="mNext">›</button></div>
      <button class="btn" id="copyPrev">Copy last month's targets</button>
      <button class="btn primary" id="saveT">Save targets</button>
    </div>
    <div class="panel"><div class="panel-head"><h2>Month targets</h2></div>
      <div class="tbl-wrap"><table><thead><tr><th class="l nosort">Salesman</th><th class="nosort">Sales target</th><th class="nosort">Recovery target</th></tr></thead><tbody>
      ${groups
        .map(
          (g) =>
            `<tr class="group"><td colspan="3">${esc(g)}</td></tr>` +
            d.rows
              .filter((r) => r.branch === g)
              .map(
                (r) => `<tr><td class="l"><b>${esc(r.name)}</b></td>
                <td><input class="tgt" data-id="${esc(r.id)}" data-key="month:${month}" data-f="sales" value="${val(r.month.sales)}"><div class="hint" data-show></div></td>
                <td><input class="tgt" data-id="${esc(r.id)}" data-key="month:${month}" data-f="recovery" value="${val(r.month.recovery)}"><div class="hint" data-show></div></td></tr>`
              )
              .join("")
        )
        .join("")}
      </tbody><tfoot><tr><td class="l">Total</td><td id="totS"></td><td id="totR"></td></tr></tfoot></table></div></div>
    <div class="panel"><div class="panel-head"><h2>Week targets (optional)</h2><span class="sub">Weeks run Monday to Sunday. Leave blank to use the month target shared out by days (shown in grey).</span></div>
      <div class="tbl-wrap"><table><thead><tr><th class="l nosort">Salesman</th>${d.weeks.map((w) => `<th class="nosort" colspan="2">Week of ${dtShort(w)}</th>`).join("")}</tr>
      <tr><th class="nosort"></th>${d.weeks.map(() => `<th class="nosort">Sales</th><th class="nosort">Recovery</th>`).join("")}</tr></thead><tbody>
      ${d.rows
        .map(
          (r) => `<tr><td class="l"><b>${esc(r.name)}</b> <span class="tag">${esc(r.branch)}</span></td>${d.weeks
            .map((w) =>
              ["sales", "recovery"]
                .map((f) => `<td><input class="tgt-w" data-id="${esc(r.id)}" data-key="week:${w}" data-f="${f}" value="${val(r.weeks[w].set[f])}" placeholder="${r.weeks[w].proRata[f] != null ? esc(short(r.weeks[w].proRata[f]).replace("₹", "")) : ""}"></td>`)
                .join("")
            )
            .join("")}</tr>`
        )
        .join("")}</tbody></table></div></div>`;

  const inputs = [...$app.querySelectorAll("input.tgt, input.tgt-w")];
  const update = () => {
    let s = 0;
    let r = 0;
    for (const i of inputs) {
      const n = parseAmount(i.value);
      i.style.borderColor = Number.isNaN(n) ? "var(--bad)" : "";
      const hint = i.parentElement.querySelector("[data-show]");
      if (hint) hint.textContent = n && !Number.isNaN(n) ? short(n) : "";
      if (i.classList.contains("tgt") && n && !Number.isNaN(n)) i.dataset.f === "sales" ? (s += n) : (r += n);
    }
    document.getElementById("totS").textContent = short(s);
    document.getElementById("totR").textContent = short(r);
  };
  inputs.forEach((i) => (i.oninput = update));
  update();
  document.getElementById("mPrev").onclick = () => go("/targets", { month: shift(-1) });
  document.getElementById("mNext").onclick = () => go("/targets", { month: shift(1) });
  document.getElementById("copyPrev").onclick = async () => {
    const prev = await api(`/api/targets?month=${shift(-1)}`);
    for (const i of $app.querySelectorAll("input.tgt")) {
      const row = prev.rows.find((x) => x.id === i.dataset.id);
      if (row?.month[i.dataset.f] != null) i.value = row.month[i.dataset.f];
    }
    update();
    toast("Copied. Press Save targets to keep them.");
  };
  document.getElementById("saveT").onclick = async () => {
    const bad = inputs.filter((i) => Number.isNaN(parseAmount(i.value)));
    if (bad.length) return toast("Some amounts are not numbers (red boxes)");
    const map = new Map();
    for (const i of inputs) {
      const k = `${i.dataset.id}|${i.dataset.key}`;
      if (!map.has(k)) map.set(k, { id: i.dataset.id, key: i.dataset.key });
      map.get(k)[i.dataset.f] = parseAmount(i.value);
    }
    await api("/api/targets", { entries: [...map.values()] });
    toast("Targets saved");
    render();
  };
}

// ─── Settings ───────────────────────────────────────────────────────────────

async function pageSettings() {
  const s = await api("/api/settings");
  const st = s.status;
  const pc = st.tallyPc;
  $app.innerHTML = `
    <h1>Settings</h1>
    <div class="sub">Where the figures come from and how they are counted.</div>
    <div class="grid2" style="margin-top:14px">
      <div class="panel"><h2>Tally PC</h2>
        <p class="sub" style="margin-top:0">The <b>Tally connector</b> runs on the PC where TallyPrime is open. It reads the salesman groups from Tally (it never changes anything in Tally) and sends them here at <b>${esc(s.syncTimes.join(", "))}</b>, and when <i>Refresh now</i> is pressed (${st.quickChecks ? "within about a minute" : `within ${esc(st.checkEvery)} minutes`}, in office hours ${esc(s.hours.from)}–${esc(s.hours.to)}).</p>
        ${
          pc.connected
            ? `<div class="form-row"><label>Connector</label><span>${pc.lastSeen ? `<span class="good">last in touch ${ago(pc.lastSeen)}</span>${pc.version ? ` · version ${esc(pc.version)}` : ""}` : '<span class="warn">downloaded, not started yet</span>'}</span></div>`
            : `<div class="note">No Tally PC is connected yet. On the Tally PC, open this page and download the connector:</div>`
        }
        ${st.branches
          .map(
            (b) => `<div class="form-row"><label>${esc(b.label)}</label><span>${
              b.ok === false && st.source === "tally" ? `<span class="bad">Failed: ${esc(b.error)}</span>${b.readAt ? `<br><span class="sub">Last good data: ${ago(b.readAt)}</span>` : ""}` : b.readAt && st.source === "tally" ? `<span class="good">Data as of ${ago(b.readAt)}</span>` : '<span class="muted">No Tally data yet</span>'
            }${b.missingGroups?.length && st.source === "tally" ? `<br><span class="warn">Groups not found in Tally: ${esc(b.missingGroups.join(", "))}</span>` : ""}</span></div>`
          )
          .join("")}
        <button class="btn primary" id="dlConn">Download the Tally connector</button>
        <div class="hint" style="margin-top:6px">${pc.connected ? "Downloading again gives a new key: the connector already on the Tally PC stops until it is replaced with the new one." : "Then unzip it on the Tally PC and double-click <b>start-connector.bat</b>. Node.js (LTS, from nodejs.org) is needed on that PC."}</div>
      </div>
      <div class="panel"><h2>Figures</h2>
        <div class="form-row"><label>Figures from</label>
          <div class="seg"><button data-src="tally" class="${s.source === "tally" ? "on" : ""}">Tally</button><button data-src="demo" class="${s.source === "demo" ? "on" : ""}">Demo (made-up)</button></div></div>
        <div class="form-row"><label>Sales counted as</label><select id="basis"><option value="gross" ${s.salesBasis === "gross" ? "selected" : ""}>Bill value with GST</option><option value="taxable" ${s.salesBasis === "taxable" ? "selected" : ""}>Taxable value (before GST)</option></select></div>
        <div class="form-row"><label>Read vouchers from</label><input type="date" id="readFrom" value="${esc(s.readFrom)}"></div>
        <div class="form-row"><label>Update at (IST)</label><input type="text" id="syncTimes" value="${esc(s.syncTimes.join(", "))}" style="width:220px"></div>
        <div class="form-row"><label>Office hours (IST)</label><input type="time" id="hFrom" value="${esc(s.hours.from)}"> to <input type="time" id="hTo" value="${esc(s.hours.to)}"></div>
        <div class="hint">Refresh now works in office hours. Outside them the Tally PC asks nothing of the portal.</div>
      </div>
    </div>
    <div class="panel"><div class="panel-head"><h2>Branches and salesmen</h2><span class="sub">Each branch is a company in Tally. Each salesman is a group in that company, holding the ledgers of the parties they look after.</span></div>
      <div class="tbl-wrap"><table id="coTbl"><thead><tr><th class="l nosort">Short name</th><th class="l nosort">Company name exactly as in Tally</th><th class="l nosort">Salesman groups (comma separated, as in Tally)</th><th class="nosort"></th></tr></thead><tbody>
      ${s.companies.map((c) => coRow(c)).join("")}
      </tbody></table></div>
      <div style="margin-top:10px"><button class="btn small" id="addCo">+ Add a branch</button></div>
    </div>
    <button class="btn primary" id="saveS">Save settings</button>`;

  let source = s.source;
  $app.querySelectorAll("[data-src]").forEach((b) =>
    b.addEventListener("click", () => {
      source = b.dataset.src;
      $app.querySelectorAll("[data-src]").forEach((x) => x.classList.toggle("on", x === b));
    })
  );
  const wireRemove = () => $app.querySelectorAll(".rmCo").forEach((b) => (b.onclick = () => b.closest("tr").remove()));
  wireRemove();
  document.getElementById("addCo").onclick = () => {
    document.querySelector("#coTbl tbody").insertAdjacentHTML("beforeend", coRow({ id: "", label: "", name: "", groups: [] }));
    wireRemove();
  };
  document.getElementById("dlConn").onclick = async () => {
    if (pc.connected && !confirm("This makes a new key. The connector already on the Tally PC stops working until you replace it with this download. Continue?")) return;
    const res = await fetch("/api/connector/download", { method: "POST" });
    if (!res.ok) return toast((await res.json()).error || "Could not download");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = "citymotors-connector.zip";
    a.click();
    toast("Downloaded. Unzip it on the Tally PC and double-click start-connector.bat");
    setTimeout(() => render(), 800);
  };
  document.getElementById("saveS").onclick = async () => {
    const companies = [...$app.querySelectorAll("#coTbl tbody tr")].map((tr) => ({
      id: tr.dataset.id || tr.querySelector(".coLabel").value,
      label: tr.querySelector(".coLabel").value,
      name: tr.querySelector(".coName").value,
      groups: tr.querySelector(".coGroups").value.split(","),
    }));
    await api("/api/settings", {
      source,
      readFrom: document.getElementById("readFrom").value,
      syncTimes: document.getElementById("syncTimes").value.split(",").map((x) => x.trim().padStart(5, "0")),
      hours: { from: document.getElementById("hFrom").value, to: document.getElementById("hTo").value },
      salesBasis: document.getElementById("basis").value,
      companies,
    });
    toast("Settings saved");
    await refreshStatus();
    render();
  };
}
const coRow = (c) =>
  `<tr data-id="${esc(c.id)}"><td class="l"><input type="text" class="coLabel" value="${esc(c.label)}" style="width:130px"></td><td class="l"><input type="text" class="coName" value="${esc(c.name)}" style="width:260px"></td><td class="l"><input type="text" class="coGroups" value="${esc(c.groups.join(", "))}" style="width:100%;min-width:280px"></td><td><button class="btn small rmCo">Remove</button></td></tr>`;

// ─── Login ──────────────────────────────────────────────────────────────────

function renderLogin() {
  $status.innerHTML = "";
  $app.innerHTML = `<div class="panel login"><h2>City Motors portal</h2><p class="sub">Enter the owner's password.</p>
    <form id="loginF"><input type="password" id="lpw" style="width:100%" autofocus><div style="margin-top:10px"><button class="btn primary">Open</button> <span id="lerr" class="bad"></span></div></form></div>`;
  document.getElementById("loginF").onsubmit = async (e) => {
    e.preventDefault();
    const res = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: document.getElementById("lpw").value }) });
    if (!res.ok) return (document.getElementById("lerr").textContent = (await res.json().catch(() => ({}))).error || "Wrong password");
    await refreshStatus();
    render();
  };
}

// ─── Router ─────────────────────────────────────────────────────────────────

async function render() {
  const { path, q } = route();
  const nav = path.startsWith("/targets") ? "targets" : path.startsWith("/settings") ? "settings" : "dash";
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === nav));
  try {
    if (path === "/salesman") await pageSalesman(q);
    else if (path === "/party") await pageParty(q);
    else if (path === "/targets") await pageTargets(q);
    else if (path === "/settings") await pageSettings(q);
    else await pageDashboard(q);
  } catch (error) {
    if (error.message !== "login") $app.innerHTML = `<div class="error">${esc(error.message)}</div>`;
  }
}

window.addEventListener("hashchange", () => {
  render();
  window.scrollTo(0, 0);
});
refreshStatus().then(render);
