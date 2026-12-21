// The 15-day report to Admin and the reviewer (plan K-1), the files expected each month (B-8) and the SOP checklist (K-4).
import { days } from "./books";
import { isOpen, stuckWhy } from "./issues";
import type { Area, AuditSettings, CashCount, Issue, Visit } from "./types";

// ------------------------------------------------------------------ files

export const FILE_KINDS = [
  { id: "bank", name: "Bank statement", folder: "Bank Statements", perBank: true },
  { id: "brs", name: "Client's BRS", folder: "BRS", optional: true },
  { id: "gstr2b", name: "GSTR-2B (JSON)", folder: "GSTR-2B", byMvc: true },
  { id: "marg", name: "Marg sales book", folder: "Marg Sales", marg: true },
  { id: "final_sales", name: "Final sales", folder: "Final Sales", marg: true },
  { id: "hsn", name: "HSN summary", folder: "HSN Summary" },
  { id: "gstr1", name: "GSTR-1 sheet", folder: "GSTR-1 Sheet" },
  { id: "gstr1_json", name: "GSTR-1 filed (JSON)", folder: "GSTR-1 JSON", byMvc: true, optional: true },
  { id: "vouchers", name: "Voucher scans", folder: "Vouchers", optional: true },
  { id: "tds_decl", name: "Transporter PAN / declarations", folder: "TDS Declarations", optional: true },
  { id: "other", name: "Other", folder: "Other", optional: true },
] as const;
export type FileKind = (typeof FILE_KINDS)[number]["id"];

/** The drop-folder sub-folder a file came from -> its kind ("Bank Statements\\SBI" -> bank). */
export function kindOfFolder(folder: string): FileKind {
  const top = folder.replace(/\\/g, "/").split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
  const hit = FILE_KINDS.find((k) => k.folder.toLowerCase() === top || k.id === top);
  return hit?.id ?? "other";
}

export interface FileEntry {
  key: string; // R2 key
  name: string;
  kind: FileKind;
  month: string; // yyyy-mm the file is for
  bank?: string; // Tally bank ledger, for statements
  size: number;
  sha256: string;
  from: string; // "agent:<PC>" or a person's name
  at: string;
  folder?: string; // the sub-folder of the client's documents folder it was found in ("Bank Statements/SBI")
  modified?: string; // when the client's staff last saved it (from the PC)
  copies?: { name: string; folder?: string; at: string }[]; // the same file found again under another name / folder
}

/** What the checks made of a file the last time they read it (audit/<CODE>/files/read.json, by file key). */
export interface FileRead { at: string; ok: boolean; note: string }

export const kindName = (id: string) => FILE_KINDS.find((k) => k.id === id)?.name ?? id;

/** The months from `from` to `to` (yyyy-mm), oldest first. */
function monthList(from: string, to: string) {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) { m = 1; y++; }
    if (out.length > 60) break;
  }
  return out;
}

export interface RegisterRow { month: string; document: string; kind: string; bank?: string; files: FileEntry[]; needed: boolean; optional: boolean }

/**
 * The documents register month by month from the audit start: each document the client should keep in the folder
 * (a statement for each bank …) with the files received for it, so the missing ones can be followed up. Optional
 * kinds appear only in months a file of them came in.
 */
export function docRegister(files: FileEntry[], s: AuditSettings, banks: string[], fromMonth: string, toMonth: string): RegisterRow[] {
  const rows: RegisterRow[] = [];
  for (const month of monthList(fromMonth, toMonth).reverse()) {
    const have = files.filter((f) => f.month === month);
    const missing = new Set(missingFiles(files, s, month, banks));
    for (const k of FILE_KINDS) {
      const optional = "optional" in k && !!k.optional;
      if ("marg" in k && k.marg && s.software !== "tally+marg") continue;
      if (k.id === "bank" && banks.length) {
        for (const b of banks) {
          const got = have.filter((f) => f.kind === "bank" && (f.bank ?? "") === b);
          rows.push({ month, document: `${k.name} - ${b}`, kind: k.id, bank: b, files: got, needed: missing.has(`${k.name} - ${b}`), optional: false });
        }
        const loose = have.filter((f) => f.kind === "bank" && !banks.includes(f.bank ?? ""));
        if (loose.length) rows.push({ month, document: `${k.name} - bank not chosen`, kind: k.id, files: loose, needed: false, optional: true });
        continue;
      }
      const got = have.filter((f) => f.kind === k.id);
      if (optional && !got.length) continue;
      const name = k.name + ("byMvc" in k && k.byMvc ? " (MVC downloads)" : "");
      rows.push({ month, document: name, kind: k.id, files: got, needed: missing.has(name), optional });
    }
  }
  return rows;
}

export function missingFiles(files: FileEntry[], s: AuditSettings, ym: string, bankLedgers: string[]): string[] {
  const have = files.filter((f) => f.month === ym);
  const out: string[] = [];
  for (const k of FILE_KINDS) {
    if ("optional" in k && k.optional) continue;
    if ("marg" in k && k.marg && s.software !== "tally+marg") continue;
    if (k.id === "bank") {
      for (const b of bankLedgers) if (!have.some((f) => f.kind === "bank" && (f.bank ?? "") === b)) out.push(`${k.name} - ${b}`);
      if (!bankLedgers.length && !have.some((f) => f.kind === "bank")) out.push(k.name);
      continue;
    }
    if (!have.some((f) => f.kind === k.id)) out.push(k.name + ("byMvc" in k && k.byMvc ? " (MVC downloads)" : ""));
  }
  return out;
}

// ------------------------------------------------------------------ the 15-day report

export interface AgentHealth {
  pcs: { pc: string; seen: string; tally: boolean; companies: string[]; dataPath?: string; version?: string; error?: string; folder?: { path: string; ok: boolean; error?: string } | null; lastUpdate?: { to: string; at: string; error?: string } | null }[];
  lastPull: string | null; // last successful pull of this company
  lastPullPc?: string;
}

export interface Report15 {
  id: string;
  code: string;
  name: string;
  from: string;
  to: string;
  made: string;
  counts: { open: number; opened: number; closed: number; notDone: number; awaitingVerdict: number; pushedOpen: number };
  byArea: { area: Area; open: number; high: number }[];
  stuck: { id: string; area: Area; title: string; why: string; owner?: string; reason?: string; since: string; pushed: boolean }[];
  pushedDone: { id: string; title: string; pushedAt: string; status: string }[];
  visits: { date: string; by: string; checked: number; found: number }[];
  cash: { at: string; total: number; difference: number | null; by: string } | null;
  suspense: { ledger: string; months: { month: string; closing: number }[]; rising: boolean }[];
  brsOld: number;
  agent: AgentHealth & { alert: string | null };
  missingFiles: { month: string; files: string[] }[];
  staff: string | null;
}

export function report15(
  p: {
    settings: AuditSettings;
    issues: Issue[];
    from: string;
    to: string;
    visits: Visit[];
    cashCounts: CashCount[];
    suspense: Report15["suspense"];
    agent: AgentHealth;
    missing: Report15["missingFiles"];
  },
  now = new Date(),
): Report15 {
  const { settings: s, issues, from, to } = p;
  const inP = (d?: string) => !!d && d.slice(0, 10) >= from && d.slice(0, 10) <= to;
  const open = issues.filter(isOpen);
  const stuck = open
    .map((i) => ({ i, why: stuckWhy(i, s.stuckDays, now) }))
    .filter((x) => x.why)
    .map(({ i, why }) => ({ id: i.id, area: i.area, title: i.title, why: why!, owner: i.ownerName, reason: i.reason, since: i.notDoneSince ?? i.firstFound, pushed: !!i.pushed }));
  const areas = [...new Set(open.map((i) => i.area))];
  const lastPullAge = p.agent.lastPull ? days(p.agent.lastPull.slice(0, 10), now.toISOString().slice(0, 10)) : null;
  const lastCash = [...p.cashCounts].sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  return {
    id: `${s.code}-${to}`,
    code: s.code,
    name: s.name,
    from,
    to,
    made: now.toISOString(),
    counts: {
      open: open.length,
      opened: issues.filter((i) => inP(i.firstFound)).length,
      closed: issues.filter((i) => i.status === "closed" && i.events.some((e) => e.what === "closed" && inP(e.at))).length,
      notDone: open.filter((i) => i.status === "not_done").length,
      awaitingVerdict: open.filter((i) => i.status === "not_done" && !i.reasonVerdict).length,
      pushedOpen: open.filter((i) => i.pushed).length,
    },
    byArea: areas.map((a) => ({ area: a, open: open.filter((i) => i.area === a).length, high: open.filter((i) => i.area === a && i.severity === "high").length })).sort((a, b) => b.high - a.high || b.open - a.open),
    stuck,
    pushedDone: issues.filter((i) => i.pushed && inP(i.pushed.at) && !isOpen(i)).map((i) => ({ id: i.id, title: i.title, pushedAt: i.pushed!.at, status: i.status })),
    visits: p.visits.filter((v) => inP(v.date)).map((v) => ({ date: v.date, by: v.by, checked: v.checked.length, found: v.found.length })),
    cash: lastCash ? { at: lastCash.at, total: lastCash.total, difference: lastCash.difference, by: lastCash.by } : null,
    suspense: p.suspense,
    brsOld: open.filter((i) => i.check === "brs_old").length,
    agent: { ...p.agent, alert: lastPullAge === null ? "The agent has never pulled this company's books" : lastPullAge > 2 ? `No pull for ${lastPullAge} days` : null },
    missingFiles: p.missing.filter((m) => m.files.length),
    staff: s.staff?.name ?? null,
  };
}

// ------------------------------------------------------------------ SOP checklist (section 11 of the SOP)

export const SOP_CHECKLIST: { id: string; text: string; area: Area }[] = [
  { id: "vouch", text: "Cash book receipts and payments vouched", area: "cash" },
  { id: "count", text: "Closing cash counted and matched with the books", area: "cash" },
  { id: "bank", text: "Bank entries on time and bank balance explained by the BRS", area: "bank" },
  { id: "suspense", text: "Suspense being cleared; pendency reasons asked", area: "bank" },
  { id: "registers", text: "Sales and purchase registers: tax value and CGST/SGST checked", area: "sales" },
  { id: "2b", text: "Purchase register matched with GSTR-2B; differences followed up", area: "purchase" },
  { id: "marg", text: "Final sales matched with Marg's sales book", area: "gst" },
  { id: "hsn", text: "HSN summary (B2B/B2C, rate-wise) and GSTR-1 sheet checked", area: "gst" },
  { id: "rcm", text: "RCM working (transport) done", area: "rcm" },
  { id: "tds", text: "TDS working (194J, 194C, 194A) done", area: "tds" },
  { id: "ledgers", text: "Balance Sheet and P&L ledgers reviewed", area: "ledgers" },
];

export interface ChecklistState { id: string; done: boolean; how: string }

/** Ticked from what the desk knows for the month: vouching complete, a cash count, checks run with their files. */
export function checklist(p: {
  vouched: { total: number; marked: number } | null;
  cashCounted: boolean;
  ran: string[];
  skipped: { area: string; why: string }[];
  margDone: boolean;
}): ChecklistState[] {
  const ranOk = (a: string, areaName = a) => p.ran.includes(a) && !p.skipped.some((s) => s.area === areaName);
  return SOP_CHECKLIST.map((c) => {
    switch (c.id) {
      case "vouch": return { id: c.id, done: !!p.vouched && p.vouched.total > 0 && p.vouched.marked === p.vouched.total, how: p.vouched ? `${p.vouched.marked} of ${p.vouched.total} vouchers marked` : "Vouching list not made" };
      case "count": return { id: c.id, done: p.cashCounted, how: p.cashCounted ? "Cash count saved" : "No cash count this month" };
      case "bank": return { id: c.id, done: ranOk("bank"), how: ranOk("bank") ? "Statements matched" : p.skipped.find((s) => s.area === "bank")?.why ?? "Not run" };
      case "suspense": return { id: c.id, done: p.ran.includes("bank"), how: p.ran.includes("bank") ? "Suspense ageing worked" : "Not run" };
      case "registers": return { id: c.id, done: p.ran.includes("registers"), how: p.ran.includes("registers") ? "Checked from Tally" : "Not run" };
      case "2b": return { id: c.id, done: p.ran.includes("2b"), how: p.ran.includes("2b") ? "Matched" : "GSTR-2B not uploaded" };
      case "marg": return { id: c.id, done: p.margDone, how: p.margDone ? "Matched" : "Marg sales book / final sales not uploaded" };
      case "hsn": return { id: c.id, done: ranOk("gst"), how: ranOk("gst") ? "Checked" : p.skipped.filter((s) => s.area === "gst").map((s) => s.why).join("; ") || "Not run" };
      case "rcm": return { id: c.id, done: ranOk("rcm"), how: ranOk("rcm") ? "Worked" : p.skipped.find((s) => s.area === "rcm")?.why ?? "Not run" };
      case "tds": return { id: c.id, done: p.ran.includes("tds"), how: p.ran.includes("tds") ? "Worked" : "Not run" };
      case "ledgers": return { id: c.id, done: ranOk("ledgers"), how: ranOk("ledgers") ? "Reviewed against the last snapshot" : p.skipped.find((s) => s.area === "ledgers")?.why ?? "Not run" };
      default: return { id: c.id, done: false, how: "" };
    }
  });
}
