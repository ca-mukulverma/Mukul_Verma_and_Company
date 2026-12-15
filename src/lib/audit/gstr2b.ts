// Purchase register vs GSTR-2B (SOP section 5; plan E-3). The 2B JSON is the file MVC downloads from the GST portal
// (Returns > GSTR-2B > Download JSON). Every difference says what differs, not only by how much.
import { inr, invKey, lastNumber, month, near, r2, toYmd } from "./books";
import type { RegisterBill } from "./registers";
import type { Finding } from "./types";

export interface B2bDoc {
  gstin: string;
  supplier: string;
  invNo: string;
  date: string;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  itcAvailable: boolean;
  rcm: boolean;
  kind: string; // B2B / B2BA / CDNR / CDNRA
  period: string; // the 2B's return period, yyyy-mm
}

const n = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);

/** Read a GSTR-2B JSON (as downloaded) into documents. Credit notes are negative. */
export function parse2b(json: unknown): B2bDoc[] {
  const root = (json ?? {}) as Record<string, unknown>;
  const data = ((root.data as Record<string, unknown>) ?? root) as Record<string, unknown>;
  const doc = (data.docdata ?? {}) as Record<string, unknown[]>;
  const rtn = String(data.rtnprd ?? root.rtnprd ?? ""); // MMYYYY
  const period = /^\d{6}$/.test(rtn) ? `${rtn.slice(2)}-${rtn.slice(0, 2)}` : "";
  const out: B2bDoc[] = [];
  for (const kind of ["b2b", "b2ba", "cdnr", "cdnra"]) {
    for (const sup of (doc[kind] ?? []) as Record<string, unknown>[]) {
      const docs = ((sup.inv ?? sup.nt ?? []) as Record<string, unknown>[]);
      for (const d of docs) {
        const isCn = kind.startsWith("cdn") && String(d.typ ?? d.ntty ?? "C").toUpperCase() === "C";
        const sign = isCn ? -1 : 1;
        // Newer files carry the tax per item; older ones on the invoice. Prefer the invoice's own figures.
        const items = (d.items ?? []) as Record<string, unknown>[];
        const sum = (k: string) => (d[k] !== undefined ? n(d[k]) : items.reduce((t, it) => t + n(it[k]), 0));
        out.push({
          gstin: String(sup.ctin ?? "").toUpperCase(),
          supplier: String(sup.trdnm ?? ""),
          invNo: String(d.inum ?? d.ntnum ?? ""),
          date: toYmd(d.dt),
          taxable: r2(sign * sum("txval")),
          igst: r2(sign * sum("igst")),
          cgst: r2(sign * sum("cgst")),
          sgst: r2(sign * sum("sgst")),
          cess: r2(sign * sum("cess")),
          itcAvailable: String(d.itcavl ?? "Y").toUpperCase() !== "N",
          rcm: String(d.rev ?? "N").toUpperCase() === "Y",
          kind: kind.toUpperCase(),
          period,
        });
      }
    }
  }
  return out;
}

export type MatchStatus = "matched" | "different" | "books_only" | "2b_only" | "itc_not_available";

export interface MatchRow {
  status: MatchStatus;
  bill?: RegisterBill;
  doc?: B2bDoc;
  why: string[]; // what differs: "invoice no. typed differently", "taxable", "tax", "date", "GSTIN"
}

const tax = (r: { igst: number; cgst: number; sgst: number }) => r.igst + r.cgst + r.sgst;

export function match2b(bills: RegisterBill[], docs: B2bDoc[], tol = 2): MatchRow[] {
  const left = [...docs];
  const out: MatchRow[] = [];
  const purchases = bills.filter((b) => (b.kind === "purchase" || b.kind === "debit_note") && tax(b) > 0);
  const take = (d: B2bDoc) => left.splice(left.indexOf(d), 1);
  for (const b of purchases) {
    const why: string[] = [];
    let d = left.find((x) => x.gstin === b.gstin && invKey(x.invNo) === invKey(b.ref));
    if (!d) {
      d = left.find((x) => x.gstin === b.gstin && lastNumber(x.invNo) && lastNumber(x.invNo) === lastNumber(b.ref));
      if (d) why.push(`invoice no. typed differently (books "${b.ref}", 2B "${d.invNo}")`);
    }
    if (!d) {
      d = left.find((x) => x.gstin === b.gstin && near(tax(x), tax(b), tol) && near(x.taxable, b.taxable, tol));
      if (d) why.push(`invoice no. different (books "${b.ref}", 2B "${d.invNo}")`);
    }
    if (!d && b.gstin) {
      // same invoice no. and value under another GSTIN: the GSTIN in the books is wrong
      d = left.find((x) => invKey(x.invNo) === invKey(b.ref) && near(tax(x), tax(b), tol));
      if (d) why.push(`GSTIN different (books ${b.gstin}, 2B ${d.gstin})`);
    }
    if (!d) {
      out.push({ status: "books_only", bill: b, why: [b.gstin ? "not in 2B" : "party has no GSTIN in the books"] });
      continue;
    }
    take(d);
    if (!near(d.taxable, b.taxable, Math.max(tol, 0.005 * Math.abs(b.taxable)))) why.push(`taxable (books ${inr(b.taxable)}, 2B ${inr(d.taxable)})`);
    if (!near(tax(d), tax(b), tol)) why.push(`tax (books ${inr(tax(b))}, 2B ${inr(tax(d))})`);
    if ((d.igst > 0) !== (b.igst > 0)) why.push(d.igst > 0 ? "2B has IGST, books CGST/SGST" : "2B has CGST/SGST, books IGST");
    if (d.date && b.date && d.date !== b.date) why.push(`date (books ${b.date}, 2B ${d.date})`);
    const status: MatchStatus = !d.itcAvailable ? "itc_not_available" : why.some((w) => /^(taxable|tax|2B has|GSTIN)/.test(w)) ? "different" : "matched";
    out.push({ status, bill: b, doc: d, why });
  }
  for (const d of left) out.push({ status: "2b_only", doc: d, why: ["bill not in the books"] });
  return out;
}

export function match2bFindings(rows: MatchRow[]): Finding[] {
  const out: Finding[] = [];
  for (const r of rows) {
    if (r.status === "matched") continue;
    const b = r.bill, d = r.doc;
    const date = b?.date ?? d?.date ?? "";
    const id = b ? b.guid : `${d!.gstin}:${invKey(d!.invNo)}`;
    const who = b ? `${b.party} bill ${b.ref}` : `${d!.supplier || d!.gstin} bill ${d!.invNo}`;
    const t = b ? tax(b) : tax(d!);
    const f: Finding = {
      key: `purchase:2b:${r.status}:${id}`,
      area: "purchase",
      check: `2b_${r.status}`,
      severity: r.status === "books_only" || r.status === "itc_not_available" ? "high" : "medium",
      title:
        r.status === "books_only" ? "In books, not in GSTR-2B: input tax at risk"
        : r.status === "2b_only" ? "In GSTR-2B, not in books: bill missing"
        : r.status === "itc_not_available" ? "2B says input tax not available"
        : "Books and GSTR-2B differ",
      detail: `${who}: ${r.why.join("; ")}.${r.status === "books_only" ? " Check whether input tax was claimed on it." : ""}`,
      date,
      voucher: b?.number,
      party: b?.party ?? d?.supplier,
      amount: r2(r.status === "different" && b && d ? tax(d) - tax(b) : t),
      period: date ? month(date) : d?.period,
    };
    out.push(f);
  }
  return out;
}
