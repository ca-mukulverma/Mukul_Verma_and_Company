/* eslint-disable @typescript-eslint/no-explicit-any */
// Finds the Tally ledger for a bill's party and the Tally stock item for a
// bill line (port of the desktop app's sg/matcher.py)
import type { Memory, Tree } from "./types";

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export const STATE_CODES: Record<string, string> = {
  "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh",
  "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
  "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
  "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
  "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
  "26": "Dadra & Nagar Haveli and Daman & Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman & Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
  "97": "Other Territory",
};

export function gstinValid(g: unknown): boolean {
  const s = String(g ?? "").trim().toUpperCase();
  if (!GSTIN_RE.test(s)) return false;
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(s[i]) * (i % 2 ? 2 : 1);
    total += Math.floor(v / 36) + (v % 36);
  }
  return CHARS[(36 - (total % 36)) % 36] === s[14];
}

export function stateFromGstin(g: unknown): string {
  const s = String(g ?? "").trim();
  return s.length >= 2 ? STATE_CODES[s.slice(0, 2)] ?? "" : "";
}

export function stateCode(state: unknown): string {
  const s = norm(state);
  for (const [k, v] of Object.entries(STATE_CODES)) if (norm(v) === s) return k;
  return "";
}

const STOP = new Set(["m", "s", "ms", "messrs", "mr", "mrs", "shri", "sri", "the", "and", "co", "company"]);

export function norm(v: unknown): string {
  let s = String(v ?? "").toLowerCase();
  s = s.replace(/&/g, " and ");
  s = s.replace(/\bm\s*\/\s*s\.?/g, " ");
  s = s.replace(/\bpvt\.?\b/g, "private");
  s = s.replace(/\bltd\.?\b/g, "limited");
  s = s.replace(/[^a-z0-9]+/g, " ");
  return s.split(" ").filter(Boolean).join(" ");
}

export function core(v: unknown): string {
  return norm(v)
    .split(" ")
    .filter((w) => w && !STOP.has(w))
    .join(" ");
}

// difflib.SequenceMatcher(None, a, b).ratio()
export function seqRatio(a: string, b: string): number {
  if (!a.length && !b.length) return 1;
  const b2j = new Map<string, number[]>();
  for (let j = 0; j < b.length; j++) {
    const l = b2j.get(b[j]);
    if (l) l.push(j);
    else b2j.set(b[j], [j]);
  }
  const longest = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
    let besti = alo,
      bestj = blo,
      bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      for (const j of b2j.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = next;
    }
    return [besti, bestj, bestsize];
  };
  let matches = 0;
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      matches += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return (2 * matches) / (a.length + b.length);
}

export function similarity(x: unknown, y: unknown): number {
  const a = core(x),
    b = core(y);
  if (!a || !b) return 0;
  if (a === b) return 1;
  // The ratio can't pass 2·shorter/(both): skip the slow part when that is low
  const seq = (2 * Math.min(a.length, b.length)) / (a.length + b.length) < 0.4 ? 0 : seqRatio(a, b);
  const ta = new Set(a.split(" ")),
    tb = new Set(b.split(" "));
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  const tok = inter / Math.max(new Set([...ta, ...tb]).size, 1);
  const contain = (a.includes(b) || b.includes(a)) && Math.min(a.length, b.length) >= 5 ? 0.9 : 0;
  return Math.max(seq, tok, contain);
}

const r2s = (v: number) => Math.round(v * 100) / 100;

export function partyCandidates(ledgers: any[], tree?: Tree | null) {
  if (!tree) return ledgers;
  const out = ledgers.filter((l) => tree.isDebtor(l.name) || tree.isCash(l.name) || tree.isBank(l.name));
  return out.length ? out : ledgers;
}

export interface PartyMatch {
  ledger: string;
  status: string;
  score: number;
  candidates: { name: string; score: number; why?: string }[];
}

export function matchParty(party: any, ledgers: any[], tree: Tree | null, memory: Memory): PartyMatch {
  const name = String(party?.name ?? "");
  const gstin = String(party?.gstin ?? "").trim().toUpperCase();
  const byName = new Set(ledgers.map((l) => l.name));
  // 1. remembered choice (a person confirmed it earlier)
  for (const key of [...(gstin ? [`gstin:${gstin}`] : []), `name:${norm(name)}`]) {
    const r = memory.party?.[key];
    if (r && byName.has(r)) return { ledger: r, status: "remembered", score: 1, candidates: [] };
  }
  const pool = partyCandidates(ledgers, tree);
  // 2. GSTIN
  if (gstin) {
    const hits = ledgers.filter((l) => String(l.gstin ?? "").toUpperCase() === gstin);
    if (hits.length) {
      hits.sort((p, q) => similarity(name, q.name) - similarity(name, p.name));
      return {
        ledger: hits[0].name,
        status: "gstin",
        score: 1,
        candidates: hits.slice(1, 5).map((h) => ({ name: h.name, score: 1, why: "same GSTIN" })),
      };
    }
  }
  // 3. exact name / alias / mailing name
  const n = norm(name);
  const namesOf = (l: any): string[] => [l.name, ...(l.aliases ?? []), ...(l.mailing_name ? [l.mailing_name] : [])].filter(Boolean);
  for (const l of pool) if (namesOf(l).some((x) => norm(x) === n)) return { ledger: l.name, status: "name", score: 1, candidates: [] };
  // 4. similar name
  const scored: [number, string][] = [];
  for (const l of pool) {
    const s = Math.max(...namesOf(l).map((x) => similarity(name, x)));
    if (s >= 0.55) scored.push([s, l.name]);
  }
  scored.sort((p, q) => q[0] - p[0] || (q[1] > p[1] ? 1 : q[1] < p[1] ? -1 : 0));
  const cands = scored.slice(0, 6).map(([s, nm]) => ({ name: nm, score: r2s(s), why: "similar name" }));
  if (scored.length && scored[0][0] >= 0.92 && (scored.length === 1 || scored[0][0] - scored[1][0] >= 0.05)) {
    return { ledger: scored[0][1], status: "fuzzy", score: r2s(scored[0][0]), candidates: cands.slice(1) };
  }
  return { ledger: "", status: "none", score: 0, candidates: cands };
}

export function partyMemoryKeys(party: any): string[] {
  const out: string[] = [];
  if (party?.gstin) out.push(`gstin:${String(party.gstin).trim().toUpperCase()}`);
  if (party?.name) out.push(`name:${norm(party.name)}`);
  return out;
}

export interface ItemMatch {
  item: string;
  status: string;
  manual?: boolean;
  candidates: { name: string; score: number }[];
}

export function matchItem(line: any, items: any[], memory: Memory): ItemMatch {
  const name = String(line?.name ?? "");
  const hsn = String(line?.hsn ?? "").trim();
  const r = memory.item?.[`name:${norm(name)}`];
  if (r && items.some((i) => i.name === r)) return { item: r, status: "remembered", candidates: [] };
  const n = norm(name);
  for (const i of items) if ([i.name, ...(i.aliases ?? [])].some((x: string) => norm(x) === n)) return { item: i.name, status: "name", candidates: [] };
  const scored: [number, string][] = [];
  for (const i of items) {
    let s = Math.max(...[i.name, ...(i.aliases ?? [])].map((x: string) => similarity(name, x)));
    if (hsn && i.hsn && String(i.hsn).startsWith(hsn.slice(0, 4))) s += 0.08;
    if (s >= 0.5) scored.push([Math.min(s, 0.99), i.name]);
  }
  scored.sort((p, q) => q[0] - p[0] || (q[1] > p[1] ? 1 : q[1] < p[1] ? -1 : 0));
  const cands = scored.slice(0, 6).map(([s, nm]) => ({ name: nm, score: r2s(s) }));
  if (scored.length && scored[0][0] >= 0.92) return { item: scored[0][1], status: "fuzzy", candidates: cands.slice(1) };
  return { item: "", status: "none", candidates: cands };
}
