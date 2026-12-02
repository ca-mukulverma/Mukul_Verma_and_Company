// Works out targets, sales, recovery and dues from the companies' snapshots.

const round = (n) => Math.round(n);
const DAY = 86_400_000;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
export const todayIso = () => {
  // India time
  return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
};
const daysInMonth = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
export const mondayOf = (iso) => {
  const dow = (new Date(iso).getUTCDay() + 6) % 7; // Monday 0
  return addDays(iso, -dow);
};
const monthEnd = (ym) => `${ym}-${String(daysInMonth(ym)).padStart(2, "0")}`;
const prevMonth = (ym, n = 1) => {
  let [y, m] = ym.split("-").map(Number);
  m -= n;
  while (m < 1) {
    m += 12;
    y -= 1;
  }
  return `${y}-${String(m).padStart(2, "0")}`;
};

export const salesmanId = (companyId, group) => `${companyId}:${group}`;

export function salesmenOf(settings) {
  const out = [];
  for (const c of settings.companies) for (const g of c.groups) out.push({ id: salesmanId(c.id, g), companyId: c.id, branch: c.label, name: g });
  return out;
}

// ─── Targets ────────────────────────────────────────────────────────────────

// The target of a period: the month's or week's own target when the period is
// exactly that month or week, otherwise the month targets shared out by day
// (a week with its own target counts with that target for its days).
export function targetFor(targets, id, from, to) {
  const t = targets[id] ?? {};
  const out = {};
  for (const field of ["sales", "recovery"]) {
    const ym = from.slice(0, 7);
    if (from === `${ym}-01` && to === monthEnd(ym)) {
      const v = t[`month:${ym}`]?.[field];
      out[field] = v ?? null;
      out[`${field}Basis`] = v == null ? "none" : "set";
      continue;
    }
    if (daysBetween(from, to) === 6 && mondayOf(from) === from && t[`week:${from}`]?.[field] != null) {
      out[field] = t[`week:${from}`][field];
      out[`${field}Basis`] = "set";
      continue;
    }
    let sum = 0;
    let any = false;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const week = t[`week:${mondayOf(d)}`]?.[field];
      if (week != null) {
        sum += week / 7;
        any = true;
        continue;
      }
      const month = t[`month:${d.slice(0, 7)}`]?.[field];
      if (month != null) {
        sum += month / daysInMonth(d.slice(0, 7));
        any = true;
      }
    }
    out[field] = any ? round(sum) : null;
    out[`${field}Basis`] = any ? "pro-rata" : "none";
  }
  return out;
}

// ─── Figures ────────────────────────────────────────────────────────────────

const balanceBefore = (ledger, day) => ledger.opening + ledger.entries.filter((e) => e.d < day).reduce((s, e) => s + e.dr - e.cr, 0);

// What is due on `day`, by age; payments are taken against the oldest bills first
export function ageing(ledger, day, readFrom) {
  const debits = [];
  if (ledger.opening > 0) debits.push({ d: null, amount: ledger.opening });
  let credits = ledger.opening < 0 ? -ledger.opening : 0;
  for (const e of ledger.entries) {
    if (e.d > day) break;
    if (e.dr) debits.push({ d: e.d, amount: e.dr });
    if (e.cr) credits += e.cr;
  }
  const buckets = { d0_30: 0, d31_60: 0, d61_90: 0, d90: 0 };
  let oldest = null;
  for (const deb of debits) {
    const left = deb.amount - Math.min(credits, deb.amount);
    credits = Math.max(0, credits - deb.amount);
    if (left <= 0.5) continue;
    const age = deb.d ? daysBetween(deb.d, day) : daysBetween(readFrom, day) + 1;
    oldest ??= deb.d ?? `before ${readFrom}`;
    if (age <= 30) buckets.d0_30 += left;
    else if (age <= 60) buckets.d31_60 += left;
    else if (age <= 90) buckets.d61_90 += left;
    else buckets.d90 += left;
  }
  for (const k of Object.keys(buckets)) buckets[k] = round(buckets[k]);
  return { ...buckets, advance: round(credits), oldest };
}

// One ledger's figures for a period
export function ledgerFigures(ledger, from, to, basis, readFrom) {
  const f = { opening: balanceBefore(ledger, from), gross: 0, taxable: 0, returns: 0, receipts: 0, otherCr: 0, otherDr: 0, bills: 0, lastSale: null, lastReceipt: null };
  for (const e of ledger.entries) {
    if (e.b === "sales" && e.dr && e.d <= to) f.lastSale = e.d;
    if (e.b === "receipt" && e.cr && e.d <= to) f.lastReceipt = e.d;
    if (e.d < from || e.d > to) continue;
    if (e.b === "sales" && e.dr) {
      f.gross += e.dr;
      f.taxable += e.tx ?? e.dr / 1.18;
      f.bills += 1;
      if (e.cr) f.otherCr += e.cr;
    } else if (e.b === "credit note" && e.cr) f.returns += e.cr;
    else if (e.b === "receipt" && e.cr) f.receipts += e.cr;
    else {
      f.otherCr += e.cr;
      f.otherDr += e.dr;
    }
  }
  const ratio = f.gross ? f.taxable / f.gross : 1 / 1.18;
  f.sales = basis === "taxable" ? f.taxable : f.gross;
  f.netSales = f.sales - (basis === "taxable" ? f.returns * ratio : f.returns);
  f.closing = f.opening + f.gross - f.returns - f.receipts - f.otherCr + f.otherDr;
  f.age = ageing(ledger, to, readFrom);
  f.dueDays = f.lastReceipt ? daysBetween(f.lastReceipt, to) : null;
  for (const k of ["opening", "gross", "taxable", "returns", "receipts", "otherCr", "otherDr", "sales", "netSales", "closing"]) f[k] = round(f[k]);
  return f;
}

const SUM_KEYS = ["opening", "gross", "taxable", "returns", "receipts", "otherCr", "otherDr", "sales", "netSales", "closing", "bills"];
const AGE_KEYS = ["d0_30", "d31_60", "d61_90", "d90", "advance"];

function addUp(rows) {
  const out = Object.fromEntries(SUM_KEYS.map((k) => [k, 0]));
  out.age = Object.fromEntries(AGE_KEYS.map((k) => [k, 0]));
  out.parties = 0;
  out.partiesBilled = 0;
  out.partiesPaid = 0;
  out.lastSale = null;
  for (const r of rows) {
    for (const k of SUM_KEYS) out[k] += r[k] ?? 0;
    for (const k of AGE_KEYS) out.age[k] += r.age?.[k] ?? 0;
    out.parties += r.parties ?? 1;
    out.partiesBilled += r.partiesBilled ?? (r.bills ? 1 : 0);
    out.partiesPaid += r.partiesPaid ?? (r.receipts ? 1 : 0);
    if (r.lastSale && (!out.lastSale || r.lastSale > out.lastSale)) out.lastSale = r.lastSale;
  }
  return out;
}

function withTarget(fig, target) {
  return {
    ...fig,
    target,
    salesPct: target.sales ? Math.round((fig.netSales / target.sales) * 1000) / 10 : null,
    recoveryPct: target.recovery ? Math.round((fig.receipts / target.recovery) * 1000) / 10 : null,
  };
}

// How much of the period has gone by (for "on track" against the targets)
export function timeGone(from, to) {
  const today = todayIso();
  if (today < from) return 0;
  if (today >= to) return 100;
  return Math.round(((daysBetween(from, today) + 1) / (daysBetween(from, to) + 1)) * 1000) / 10;
}

export function salesmanRows(ctx, from, to, onlyCompany) {
  const { settings, snapshots, targets } = ctx;
  const rows = [];
  for (const s of salesmenOf(settings)) {
    if (onlyCompany && s.companyId !== onlyCompany) continue;
    const snap = snapshots[s.companyId];
    const ledgers = snap ? snap.ledgers.filter((l) => l.salesman.toLowerCase() === s.name.toLowerCase()) : [];
    const fig = addUp(ledgers.map((l) => ledgerFigures(l, from, to, settings.salesBasis, snap.from)));
    rows.push({ ...s, ...withTarget(fig, targetFor(targets, s.id, from, to)), hasData: Boolean(snap) });
  }
  return rows;
}

export function totals(rows) {
  const fig = addUp(rows);
  const target = { sales: 0, recovery: 0 };
  let anyS = false;
  let anyR = false;
  for (const r of rows) {
    if (r.target.sales != null) {
      target.sales += r.target.sales;
      anyS = true;
    }
    if (r.target.recovery != null) {
      target.recovery += r.target.recovery;
      anyR = true;
    }
  }
  return withTarget(fig, { sales: anyS ? target.sales : null, recovery: anyR ? target.recovery : null });
}

// 12 months up to the month of `to`
export function trend(ctx, to, filter) {
  const out = [];
  const last = to.slice(0, 7);
  for (let i = 11; i >= 0; i--) {
    const ym = prevMonth(last, i);
    const from = `${ym}-01`;
    const end = monthEnd(ym);
    const rows = salesmanRows(ctx, from, end).filter(filter);
    const t = totals(rows);
    out.push({ month: ym, sales: t.netSales, recovery: t.receipts, salesTarget: t.target.sales, recoveryTarget: t.target.recovery });
  }
  return out;
}

export function findSalesman(ctx, id) {
  return salesmenOf(ctx.settings).find((s) => s.id === id) ?? null;
}

export function partiesOf(ctx, id, from, to) {
  const s = findSalesman(ctx, id);
  if (!s) return null;
  const snap = ctx.snapshots[s.companyId];
  if (!snap) return { salesman: s, parties: [] };
  const parties = snap.ledgers
    .filter((l) => l.salesman.toLowerCase() === s.name.toLowerCase())
    .map((l) => ({ name: l.name, subGroup: l.subGroup, ...ledgerFigures(l, from, to, ctx.settings.salesBasis, snap.from) }));
  return { salesman: s, parties };
}

export function vouchersOf(ctx, id, from, to) {
  const s = findSalesman(ctx, id);
  const snap = s && ctx.snapshots[s.companyId];
  if (!snap) return [];
  const out = [];
  for (const l of snap.ledgers) {
    if (l.salesman.toLowerCase() !== s.name.toLowerCase()) continue;
    for (const e of l.entries) if (e.d >= from && e.d <= to) out.push({ party: l.name, ...e });
  }
  return out.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
}

export function partyLedger(ctx, id, name, from, to) {
  const s = findSalesman(ctx, id);
  const snap = s && ctx.snapshots[s.companyId];
  const ledger = snap?.ledgers.find((l) => l.name === name);
  if (!ledger) return null;
  const fig = ledgerFigures(ledger, from, to, ctx.settings.salesBasis, snap.from);
  let bal = fig.opening;
  const entries = ledger.entries
    .filter((e) => e.d >= from && e.d <= to)
    .map((e) => {
      bal += e.dr - e.cr;
      return { ...e, bal: round(bal) };
    });
  // Month by month for this party (12 months)
  const months = [];
  const last = to.slice(0, 7);
  for (let i = 11; i >= 0; i--) {
    const ym = prevMonth(last, i);
    const m = ledgerFigures(ledger, `${ym}-01`, monthEnd(ym), ctx.settings.salesBasis, snap.from);
    months.push({ month: ym, sales: m.netSales, recovery: m.receipts, closing: m.closing });
  }
  return { salesman: s, name: ledger.name, subGroup: ledger.subGroup, readFrom: snap.from, ...fig, entries, months };
}
