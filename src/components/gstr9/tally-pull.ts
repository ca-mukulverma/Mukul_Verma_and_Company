import { askTallyExtension, tallyStatus } from "@/components/billing/tally-extension";
import { parseGroups, parseLedgers, parseStockItems, parseVouchers, parseVoucherTypes, type TallyBooksFile, type TallyVoucher } from "@/lib/gstr9-books";
import { tallyError } from "@/lib/tally-xml";
import { uploadGstr9File } from "./upload";
import type { PurchaseDoc, SalesDoc } from "@/lib/gst-read/detail";

// Getting a client's books out of Tally for GSTR-9 (docs/GSTR9.md §7.5): the
// Tally extension (1.4.0 on) on the PC where TallyPrime has the company
// open, or an XML exported from Tally by hand (Day Book, and the masters).

export const tallyCompanies = async () => {
  const s = await tallyStatus();
  if (!s.ok) throw new Error(s.error ?? "Tally didn't answer");
  return s.companies ?? [];
};

const pad = (n: number) => String(n).padStart(2, "0");
function monthsBetween(from: string, to: string) {
  const out: { from: string; to: string }[] = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number);
  for (;;) {
    const start = `${y}-${pad(m)}-01`;
    if (start > to) break;
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    out.push({ from: start < from ? from : start, to: end > to ? to : end });
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

function dedupe(list: TallyVoucher[]) {
  const seen = new Set<string>();
  return list.filter((v) => (seen.has(v.id) ? false : (seen.add(v.id), true)));
}

export async function readFromTally(company: string, from: string, to: string, onProgress: (text: string) => void, shouldStop: () => boolean): Promise<TallyBooksFile> {
  onProgress("Reading the ledgers, groups and voucher types…");
  const masters = await askTallyExtension<{ groups?: string; ledgers?: string; voucherTypes?: string; stockItems?: string }>({ type: "tally-books-masters", company, from, to }, 600_000);
  if (!masters.ok) throw new Error(masters.error ?? "Tally didn't answer");
  const vouchers: TallyVoucher[] = [];
  const parts = monthsBetween(from, to);
  for (const [i, p] of parts.entries()) {
    if (shouldStop()) throw new Error("Stopped");
    onProgress(`Reading the vouchers of ${p.from.slice(0, 7)} (${i + 1} of ${parts.length}); ${vouchers.length} so far…`);
    const answer = await askTallyExtension<{ xml?: string }>({ type: "tally-books-vouchers", company, from: p.from, to: p.to }, 900_000);
    if (!answer.ok) throw new Error(answer.error ?? "Tally didn't answer");
    vouchers.push(...parseVouchers(answer.xml ?? ""));
  }
  return {
    format: "mvc-tally-books",
    version: 1,
    company,
    readAt: new Date().toISOString(),
    from,
    to,
    groups: parseGroups(masters.groups ?? ""),
    ledgers: parseLedgers(masters.ledgers ?? ""),
    voucherTypes: parseVoucherTypes(masters.voucherTypes ?? ""),
    stockItems: parseStockItems(masters.stockItems ?? ""),
    vouchers: dedupe(vouchers),
  };
}

// Tally writes XML in UTF-8 or UTF-16
function decode(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes.length > 3 && bytes[1] === 0 && bytes[3] === 0) return new TextDecoder("utf-16le").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

// XML files exported from Tally (Day Book with the vouchers; the masters
// as "All Masters" if exported too), for one company
export async function readTallyXmlFiles(files: File[], company: string, from: string, to: string): Promise<TallyBooksFile> {
  const out: TallyBooksFile = { format: "mvc-tally-books", version: 1, company, readAt: new Date().toISOString(), from, to, groups: [], ledgers: [], voucherTypes: [], stockItems: [], vouchers: [] };
  for (const f of files) {
    const text = decode(await f.arrayBuffer());
    const err = tallyError(text);
    if (err) throw new Error(`${f.name}: Tally reported "${err}"`);
    out.groups.push(...parseGroups(text));
    out.ledgers.push(...parseLedgers(text));
    out.voucherTypes.push(...parseVoucherTypes(text));
    out.stockItems.push(...parseStockItems(text));
    out.vouchers.push(...parseVouchers(text));
  }
  if (!out.vouchers.length) throw new Error("No vouchers found in the file(s): export the Day Book from Tally as XML (Alt+E → Export → Day Book, period: the year)");
  out.vouchers = dedupe(out.vouchers).filter((v) => v.d >= from && v.d <= to);
  // A Day Book alone has no voucher types: take the names as they are
  if (!out.voucherTypes.length) out.voucherTypes = [...new Set(out.vouchers.map((v) => v.vt))].map((name) => ({ name, base: /credit note/i.test(name) ? "Credit Note" : /debit note/i.test(name) ? "Debit Note" : /sale/i.test(name) ? "Sales" : /purchase/i.test(name) ? "Purchase" : /journal/i.test(name) ? "Journal" : "" }));
  return out;
}

// Stored on the job as one file (gzipped by the upload)
export async function saveBooksFile(jobId: string, file: TallyBooksFile): Promise<string> {
  const name = `tally-books-${file.company.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 60)}-${file.from}-${file.to}.json`;
  const blob = new File([JSON.stringify(file)], name, { type: "application/json" });
  const { id } = await uploadGstr9File(jobId, blob, { kind: "TALLY_BOOKS" });
  if (!id) throw new Error("The books file was not saved");
  return id;
}

export async function loadBooksFile(fileId: string): Promise<TallyBooksFile> {
  const response = await fetch(`/api/gstr9/files/${fileId}`);
  if (!response.ok) throw new Error("The books file could not be loaded (removed?): read the company from Tally again");
  const data = await response.json();
  if (data?.format !== "mvc-tally-books") throw new Error("Not a books file");
  return data as TallyBooksFile;
}

// The returns' documents read on the server (gzipped JSON in storage)
export async function loadDetailDocs(jobId: string): Promise<{ sales: SalesDoc[]; purchases: PurchaseDoc[] }> {
  const res = await fetch(`/api/gstr9/jobs/${jobId}/detail`);
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error ?? "The JSONs are not read yet");
  const file = await fetch(body.url);
  if (!file.ok || !file.body) throw new Error("The documents could not be loaded: press Read everything again");
  const raw = await new Response(file.body.pipeThrough(new DecompressionStream("gzip"))).text();
  return JSON.parse(raw);
}

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
