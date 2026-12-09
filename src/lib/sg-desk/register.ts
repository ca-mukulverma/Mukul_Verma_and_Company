/* eslint-disable @typescript-eslint/no-explicit-any */
// The month's columnar sales register, as Tally's Sales Register in columnar
// view: one row per sales voucher, one column per ledger (sales ledgers,
// then duties & taxes, then the rest), a total row. Made from the vouchers
// read from Tally through the extension, so nothing has to be exported from
// Tally by hand.
import type { Voucher } from "./tally";
import { dmy, r2, round } from "./util";

// Voucher types that are sales (not receipts): under Sales, or named *sale*
export function salesOnlyTypes(vtypes: { name: string; parent: string }[]): Set<string> {
  const parent = new Map(vtypes.map((v) => [v.name, v.parent]));
  const root = (n: string) => {
    const seen = new Set<string>();
    let cur = n;
    while (cur && !seen.has(cur) && parent.get(cur) && parent.get(cur) !== cur) {
      seen.add(cur);
      cur = parent.get(cur)!;
    }
    return (cur || "").toLowerCase().trim();
  };
  const out = new Set<string>();
  for (const v of vtypes) {
    const r = root(v.name),
      n = v.name.toLowerCase();
    if (r.includes("receipt") || n.includes("receipt") || n.includes("order") || r === "memorandum") continue;
    if (r.endsWith("sales") || n.includes("sale")) out.add(n);
  }
  return out;
}

function groupRoot(groups: { name: string; parent: string }[]) {
  const parent = new Map(groups.map((g) => [g.name.toLowerCase(), (g.parent || "").toLowerCase()]));
  return (g: string) => {
    let cur = (g || "").toLowerCase();
    const seen = new Set<string>();
    while (parent.get(cur) && !seen.has(cur) && parent.get(cur) !== cur && parent.get(cur) !== "primary") {
      seen.add(cur);
      cur = parent.get(cur)!;
    }
    return cur;
  };
}

export interface RegisterRow {
  date: string;
  party: string;
  type: string;
  number: string;
  gstin: string;
  qty: number;
  value: number;
  gross: number;
  cols: Record<string, number>;
}

export interface Register {
  rows: RegisterRow[];
  columns: string[];
  totals: { qty: number; value: number; gross: number; cols: Record<string, number> };
}

// Credit amounts are positive in Tally's XML, debits negative; the register
// shows the credits (sales, taxes) positive, the party's debit as Gross Total
export function buildRegister(vouchers: Voucher[], masters: { ledgers: any[]; groups: { name: string; parent: string }[] } | null): Register {
  const ledgers = new Map((masters?.ledgers ?? []).map((l: any) => [String(l.name).toLowerCase(), l]));
  const root = groupRoot(masters?.groups ?? []);
  const rows: RegisterRow[] = [];
  const seenCols = new Set<string>();
  const sorted = [...vouchers].filter((v) => !v.cancelled && !v.optional).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.number).localeCompare(String(b.number), undefined, { numeric: true })));
  for (const v of sorted) {
    const cols: Record<string, number> = {};
    const partyName = v.party || v.ledgers.find((l: any) => l.is_party)?.ledger || "";
    let gross = 0;
    let partyFound = false;
    for (const l of v.ledgers) {
      if (!partyFound && (l.is_party || l.ledger === partyName)) {
        gross += -l.amount;
        partyFound = true;
        continue;
      }
      cols[l.ledger] = r2((cols[l.ledger] ?? 0) + l.amount);
    }
    let qty = 0,
      value = 0;
    for (const i of v.items) {
      qty += Math.abs(i.qty || 0);
      value += Math.abs(i.amount || 0);
      for (const a of i.allocations) cols[a.ledger] = r2((cols[a.ledger] ?? 0) + a.amount);
    }
    if (!partyFound) gross = Object.values(cols).reduce((a, b) => a + b, 0);
    for (const k of Object.keys(cols)) {
      if (!cols[k]) delete cols[k];
      else seenCols.add(k);
    }
    const party = ledgers.get(partyName.toLowerCase());
    rows.push({ date: v.date, party: partyName || v.buyer_name || "", type: v.voucher_type, number: v.number, gstin: party?.gstin ?? "", qty: round(qty, 3), value: r2(value), gross: r2(gross), cols });
  }
  const rank = (name: string) => {
    const l = ledgers.get(name.toLowerCase());
    const r = l ? root(l.parent) : "";
    if (r.includes("sales")) return 0;
    if (r.includes("duties") || r.includes("tax") || /gst|cess/i.test(name)) return 1;
    return 2;
  };
  const columns = [...seenCols].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const totals = { qty: 0, value: 0, gross: 0, cols: {} as Record<string, number> };
  for (const r of rows) {
    totals.qty += r.qty;
    totals.value += r.value;
    totals.gross += r.gross;
    for (const c of columns) totals.cols[c] = r2((totals.cols[c] ?? 0) + (r.cols[c] ?? 0));
  }
  totals.qty = round(totals.qty, 3);
  totals.value = r2(totals.value);
  totals.gross = r2(totals.gross);
  return { rows, columns, totals };
}

export async function registerXlsx(reg: Register, meta: { company: string; from: string; to: string }): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sales Register");
  const fixed = ["Date", "Particulars", "Voucher Type", "Voucher No.", "GSTIN/UIN", "Quantity", "Value", "Gross Total"];
  const width = fixed.length + reg.columns.length;
  ws.addRow([meta.company]).font = { bold: true, size: 13 };
  ws.addRow(["Sales Register (columnar)"]).font = { bold: true };
  ws.addRow([`${dmy(meta.from)} to ${dmy(meta.to)}`]);
  for (const r of [1, 2, 3]) ws.mergeCells(r, 1, r, Math.max(width, 4));
  ws.addRow([]);
  const head = ws.addRow([...fixed, ...reg.columns]);
  head.font = { bold: true };
  head.alignment = { wrapText: true, vertical: "middle" };
  head.eachCell((c) => {
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDDEBF7" } };
    c.border = { bottom: { style: "thin" } };
  });
  for (const r of reg.rows) {
    const [y, m, d] = r.date.split("-").map(Number);
    ws.addRow([new Date(Date.UTC(y, m - 1, d)), r.party, r.type, r.number, r.gstin, r.qty || null, r.value || null, r.gross, ...reg.columns.map((c) => r.cols[c] ?? null)]);
  }
  const tot = ws.addRow(["", "Grand Total", "", "", "", reg.totals.qty || null, reg.totals.value || null, reg.totals.gross, ...reg.columns.map((c) => reg.totals.cols[c] ?? 0)]);
  tot.font = { bold: true };
  tot.eachCell((c) => (c.border = { top: { style: "thin" }, bottom: { style: "double" } }));
  ws.getColumn(1).numFmt = "dd-mmm-yyyy";
  ws.getColumn(1).width = 12;
  ws.getColumn(2).width = 34;
  ws.getColumn(3).width = 14;
  ws.getColumn(4).width = 14;
  ws.getColumn(5).width = 17;
  ws.getColumn(6).width = 10;
  for (let i = 7; i <= width; i++) {
    ws.getColumn(i).numFmt = "#,##0.00";
    ws.getColumn(i).width = 15;
  }
  ws.views = [{ state: "frozen", ySplit: 5, xSplit: 2 }];
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
