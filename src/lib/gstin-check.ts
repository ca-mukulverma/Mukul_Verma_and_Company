import { gstState, panOfGstin } from "@/lib/gst-states";

// The GSTIN check on every file uploaded for a client or a GSTR-9: the
// browser reads which GSTINs a file shows (components/compliance/
// file-gstins.ts), and the server refuses a file of another party with the
// reason, before it is stored. A GST return must show its GSTIN; any other
// paper is refused only when it shows another party's.

// What one file (or one file inside a ZIP) shows
export interface FileGstins {
  name: string;
  // The GSTIN it is of: a return's, a Table 8A's
  owner: string | null;
  // Every GSTIN in it, or in its name when nothing in it could be read
  gstins: string[];
  // A sheet or JSON: several GSTINs in it are a list of parties (a purchase
  // register), not the party it is of
  list: boolean;
}

export const GSTIN_IN_TEXT = /(?<![0-9A-Z])\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9](?![0-9A-Z])/g;
export const gstinsIn = (text: string) => [...new Set(text.toUpperCase().match(GSTIN_IN_TEXT) ?? [])];

const shown = (gstin: string) => `${gstin}${gstState(gstin) ? ` (${gstState(gstin)})` : ""}`;

// Why a file can't be kept for this GSTIN; null when it can. isReturn: a GST
// return or a GSTR-9 paper, which must show the GSTIN
export function gstinProblem(files: FileGstins[] | null | undefined, own: string | null | undefined, isReturn: boolean): string | null {
  const mine = own?.trim().toUpperCase() || null;
  if (!files?.length) return "Rejected: this file's GSTIN was not checked. Refresh the page and upload it again";
  if (isReturn && !mine) return "Rejected: no GSTIN is saved for this party, so the file can't be checked. Save the GSTIN first, then upload";
  if (!mine) return null;
  const pan = panOfGstin(mine);
  for (const f of files) {
    const of = files.length > 1 ? `${f.name} in it` : "this file";
    if (f.owner) {
      if (f.owner !== mine) return `Rejected: ${of} is of GSTIN ${shown(f.owner)}, not this party's ${mine}`;
      continue;
    }
    if (f.gstins.includes(mine)) continue;
    const others = f.gstins.filter((g) => isReturn || panOfGstin(g) !== pan);
    if (isReturn) {
      if (others.length) return `Rejected: ${of} shows GSTIN ${others.slice(0, 3).map(shown).join(", ")}, not this party's ${mine}`;
      return `Rejected: no GSTIN found in ${of} (a scan, password-protected or damaged?), so it can't be checked against ${mine}. Upload the file as downloaded from the GST portal`;
    }
    // Another state's GSTIN of the same PAN is the party's own
    if (others.length < f.gstins.length) continue;
    if (others.length && others.length <= (f.list ? 1 : 2)) return `Rejected: ${of} shows GSTIN ${others.map(shown).join(", ")}, not this party's ${mine}`;
  }
  return null;
}
