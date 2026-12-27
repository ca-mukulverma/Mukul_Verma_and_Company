import { GST_STATES } from "@/lib/gst-states";
import type { LedgerMap, TallyBooksFile, TallyVoucher } from "@/lib/gstr9-books";

// One Tally company for a firm registered in several states (docs/GSTR9.md
// §7.5): GSTR-9 is made for each GSTIN, so each voucher has to go to one
// state. Where Tally itself has the registrations, the voucher's own GSTIN
// tells. Often it has only one of them (every voucher then carries that
// GSTIN) and the states are kept apart by ledgers: OUTPUT CGST@9%, OUTPUT
// CGST @9% GJ, OUTPUT CGST@9% (U.P). Here every GST ledger is given a state
// (suggested from its name, group and vouchers; staff check and save it) and
// the tax ledgers of a voucher decide whose it is.

// A ledger used by more than one state: it doesn't tell
export const SHARED = "*";

export interface StateSplit {
  kind: "states";
  // The state (code) of the ledgers that carry no state in their name
  home: string;
  // Tax, sales and purchase ledgers: state code, or SHARED
  ledgers: Record<string, string>;
  // Vouchers staff gave to a state themselves, by voucher id
  vouchers?: Record<string, string>;
  // Party ledgers that are the firm's own branches in other states
  branches?: string[];
}

const SHORT: Record<string, string[]> = {
  "01": ["JK"], "02": ["HP"], "03": ["PB"], "04": ["CHD"], "05": ["UK"], "06": ["HR"], "07": ["DL"], "08": ["RJ", "RAJ"], "09": ["UP"],
  "10": ["BR"], "19": ["WB"], "20": ["JH"], "21": ["OD"], "22": ["CG"], "23": ["MP"], "24": ["GJ", "GUJ"], "27": ["MH", "MAH"], "29": ["KA", "KAR"],
  "30": ["GOA"], "32": ["KL"], "33": ["TN"], "36": ["TG", "TS"], "37": ["AP"],
};
// "CG" is also capital goods and "HP" a make: only looked for when the firm
// is known to be registered there
const UNSURE = new Set(["CG", "HP"]);

const PATTERNS = new Map(
  Object.entries(GST_STATES).map(([code, name]) => {
    const make = (list: string[]) => new RegExp(`(^|[^A-Za-z])(${list.join("|")})(?![A-Za-z])`, "i");
    const full = name.replace(/ /g, "\\s*");
    const dotted = (s: string) => s.split("").join("\\.?\\s?");
    const short = SHORT[code] ?? [];
    return [code, { all: make([full, ...short.map(dotted)]), sure: make([full, ...short.filter((s) => !UNSURE.has(s)).map(dotted)]) }] as const;
  })
);

// The one state a name speaks of, among these; null when none or several
function stateIn(text: string, codes: string[]): string | null {
  const found = codes.filter((c) => PATTERNS.get(c)?.all.test(text));
  return found.length === 1 ? found[0] : null;
}

const groupPaths = (file: Pick<TallyBooksFile, "groups">) => {
  const parent = new Map(file.groups.map((g) => [g.name.toLowerCase(), g.parent]));
  return (group: string) => {
    const out: string[] = [];
    for (let g = group; g && out.length < 15; g = parent.get(g.toLowerCase()) ?? "") out.push(g);
    return out;
  };
};
const TAX = /^(out|in|gst|rcm)_/;
const isTax = (m?: LedgerMap) => !!m && TAX.test(m.role);
const isSales = (m?: LedgerMap) => !!m && m.role.startsWith("sales");
const isValue = (m?: LedgerMap) => isSales(m) || m?.role === "purchase_goods";

export type RoleMap = Map<string, LedgerMap>;
export const roleMap = (mapping: { ledgers: Record<string, LedgerMap> } | null | undefined): RoleMap => new Map(Object.entries(mapping?.ledgers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));

type Kind = "tax" | "sales" | "purchase";
// The ledgers that tell a voucher's state: by the mapping, else (not mapped
// yet) by their Tally group
function telling(file: TallyBooksFile, map: RoleMap): { name: string; kind: Kind; path: string[] }[] {
  const path = groupPaths(file);
  const out: { name: string; kind: Kind; path: string[] }[] = [];
  for (const l of file.ledgers) {
    const p = path(l.group);
    const m = map.get(l.name.toLowerCase());
    let kind: Kind | null = null;
    if (m) kind = isTax(m) ? "tax" : isSales(m) ? "sales" : m.role === "purchase_goods" ? "purchase" : null;
    else if (p.some((g) => /^duties & taxes$/i.test(g))) kind = "tax";
    else if (p.some((g) => /^sales accounts$/i.test(g))) kind = "sales";
    else if (p.some((g) => /^purchase accounts$/i.test(g))) kind = "purchase";
    if (kind) out.push({ name: l.name, kind, path: p });
  }
  return out;
}

// States named in the tax ledgers of a company, other than its GSTIN's own:
// not empty when one Tally company is kept for several registrations
export function statesInTaxLedgers(file: TallyBooksFile, own: string): string[] {
  const path = groupPaths(file);
  const found = new Set<string>();
  for (const l of file.ledgers) {
    const p = path(l.group);
    if (!p.some((g) => /^duties & taxes$/i.test(g))) continue;
    for (const text of [l.name, ...p]) for (const [code, re] of PATTERNS) if (code !== own && re.sure.test(text)) found.add(code);
  }
  return [...found].sort();
}

// Whose the ledgers with no state in their name are: Madhya Pradesh's when the
// firm is registered there (its ledgers came first, those of the other states
// were added later with GJ, (U.P)). Else the state of the GSTIN on most
// vouchers, else this GSTIN's. Never this GSTIN's first: the split would then
// change with the GSTR-9 it is opened from.
export function homeState(file: Pick<TallyBooksFile, "vouchers">, codes: string[], own: string): string {
  if (codes.includes("23")) return "23";
  const count = new Map<string, number>();
  for (const v of file.vouchers) {
    const code = v.cg?.slice(0, 2);
    if (code && codes.includes(code)) count.set(code, (count.get(code) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? own;
}

// Another state for the ledgers with none in their name: the ledgers that
// were as suggested follow, those staff changed by hand stay
export function changeHome(split: StateSplit, was: StateSplit, next: StateSplit): StateSplit {
  const ledgers = { ...split.ledgers };
  for (const [name, code] of Object.entries(next.ledgers)) if (!ledgers[name] || ledgers[name] === was.ledgers[name]) ledgers[name] = code;
  return { ...split, home: next.home, ledgers };
}

// The split as it looks from the books, for staff to check
export function suggestSplit(file: TallyBooksFile, codes: string[], home: string, mapping: { ledgers: Record<string, LedgerMap> } | null): StateSplit {
  const list = telling(file, roleMap(mapping));
  const ledgers: Record<string, string> = {};
  const open: typeof list = [];
  for (const l of list) {
    let code = stateIn(l.name, codes);
    for (const g of l.path) code ??= stateIn(g, codes);
    if (code) ledgers[l.name] = code;
    else if (l.kind === "tax") ledgers[l.name] = home;
    else open.push(l);
  }
  // A sales or purchase ledger without a state: that of the tax with it
  const tax = new Map(list.filter((l) => l.kind === "tax").map((l) => [l.name.toLowerCase(), ledgers[l.name]]));
  const seen = new Map(open.map((l) => [l.name.toLowerCase(), new Set<string>()]));
  for (const v of file.vouchers) {
    const states = new Set(v.l.map(([n]) => tax.get(n.toLowerCase())).filter((x): x is string => !!x));
    if (states.size === 1) for (const [n] of v.l) seen.get(n.toLowerCase())?.add([...states][0]);
  }
  for (const l of open) {
    const s = [...seen.get(l.name.toLowerCase())!];
    ledgers[l.name] = s.length > 1 ? SHARED : (s[0] ?? home);
  }
  // Branches: parties called as the company is (their GSTIN is often not
  // entered; those with the firm's PAN in it are known without this list)
  const own = nameStart(file.company);
  const branches = file.ledgers.filter((l) => !(l.name in ledgers) && !!own && nameStart(l.name) === own).map((l) => l.name);
  return { kind: "states", home, ledgers, branches };
}
const nameStart = (s: string) => {
  const w = s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
  return w.length > 1 ? w.slice(0, 2).join(" ") : "";
};

export interface VoucherState {
  // null: the ledgers don't tell
  code: string | null;
  // Why staff should look at it
  why?: string;
  // Staff gave the state themselves
  byStaff?: boolean;
}

const stateName = (code: string) => GST_STATES[code] ?? code;

// Whose voucher it is. Undefined: it has no GST or sales ledger, so it is in
// no figure whichever state it belongs to
export function stateOfVoucher(v: TallyVoucher, split: StateSplit, map: RoleMap, placed: Map<string, string>): VoucherState | undefined {
  const tax = new Map<string, number>();
  const value = new Map<string, number>();
  let matters = false;
  for (const [name, amt] of v.l) {
    const k = name.toLowerCase();
    const m = map.get(k);
    if (!isTax(m) && !isValue(m)) continue;
    if (isTax(m) || isSales(m)) matters = true;
    const code = placed.get(k);
    if (!code || code === SHARED) continue;
    const into = isTax(m) ? tax : value;
    into.set(code, (into.get(code) ?? 0) + Math.abs(amt));
  }
  if (!matters) return undefined;
  const staff = split.vouchers?.[v.id];
  if (staff) return { code: staff, byStaff: true };
  const top = (x: Map<string, number>) => [...x].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const names = (x: Map<string, number>) => [...x.keys()].map(stateName).join(" and ");
  if (tax.size > 1) return { code: top(tax), why: `Tax ledgers of ${names(tax)} in one voucher` };
  if (tax.size === 1) {
    const code = top(tax)!;
    const others = [...value.keys()].filter((c) => c !== code);
    return { code, ...(others.length && { why: `Tax ledger of ${stateName(code)}, sales / purchase ledger of ${others.map(stateName).join(" and ")}` }) };
  }
  if (value.size === 1) return { code: top(value) };
  if (value.size > 1) return { code: top(value), why: `Sales / purchase ledgers of ${names(value)} in one voucher` };
  return { code: null, why: "Its ledgers are not given to a state" };
}

export const placedLedgers = (split: StateSplit) => new Map(Object.entries(split.ledgers).map(([k, v]) => [k.toLowerCase(), v]));

// GST, sales and purchase ledgers used in the vouchers but not in the split
// (made in Tally after it was saved, or mapped since)
export function notPlaced(file: TallyBooksFile, split: StateSplit, map: RoleMap): string[] {
  const placed = placedLedgers(split);
  const out = new Map<string, string>();
  for (const v of file.vouchers)
    for (const [n] of v.l) {
      const k = n.toLowerCase();
      if (!placed.has(k) && (isTax(map.get(k)) || isValue(map.get(k)))) out.set(k, n);
    }
  return [...out.values()].sort();
}

// GST and sales ledgers mapped "not for GST" in a company split by state: a
// mapping made for one GSTIN leaves out the other states' ledgers, and used in
// another GSTIN its books are empty. The split already keeps the states apart,
// so every state's ledgers are mapped alike. Suggested: as the same ledger of
// another state is mapped (OUTPUT CGST@9% (U.P) for OUTPUT CGST @9% GJ), else
// by its name
export function ignoredLedgers(file: TallyBooksFile, split: StateSplit, map: RoleMap): { ledger: string; code: string; suggested: LedgerMap }[] {
  const path = groupPaths(file);
  const placed = placedLedgers(split);
  const codes = [...new Set([split.home, ...Object.values(split.ledgers)])].filter((c) => c !== SHARED);
  const used = new Set(file.vouchers.flatMap((v) => v.l.map(([n]) => n.toLowerCase())));
  const twins = new Map<string, LedgerMap | null>();
  for (const l of file.ledgers) {
    const m = map.get(l.name.toLowerCase());
    if (!isTax(m) && !isValue(m)) continue;
    const k = noState(l.name, codes);
    const was = twins.get(k);
    twins.set(k, was === undefined || was?.role === m!.role ? m! : null);
  }
  const out: { ledger: string; code: string; suggested: LedgerMap }[] = [];
  for (const l of file.ledgers) {
    const k = l.name.toLowerCase();
    if (map.get(k)?.role !== "ignore" || !used.has(k)) continue;
    const p = path(l.group);
    const tax = p.some((g) => /^duties & taxes$/i.test(g));
    const sales = p.some((g) => /^sales accounts$/i.test(g));
    if (!tax && !sales) continue;
    const code = placed.get(k) ?? stateIn(l.name, codes) ?? split.home;
    const twin = twins.get(noState(l.name, codes));
    const suggested = twin && (tax ? isTax(twin) : isSales(twin)) ? twin : byName(l.name, tax);
    if (suggested) out.push({ ledger: l.name, code, suggested: { role: suggested.role, ...(suggested.rate && { rate: suggested.rate }) } });
  }
  return out;
}

// A ledger's name without its state, spaces and signs
function noState(name: string, codes: string[]): string {
  let s = name;
  for (const c of codes) s = s.replace(PATTERNS.get(c)?.all ?? /$^/, "$1");
  return s.toLowerCase().replace(/[^a-z0-9.%]+/g, "").replace(/\.(?!\d)/g, "");
}

// Only names that say it plainly: a GST payment or set-off ledger stays out
function byName(name: string, tax: boolean): LedgerMap | null {
  const pct = Number(name.match(/(\d+(?:\.\d+)?)\s*%/)?.[1] ?? 0);
  if (!tax) {
    if (/exempt|nil|export|sez|non.?gst/i.test(name) || !/gst|tax/i.test(name)) return null;
    return { role: "sales", ...(pct && { rate: pct }) };
  }
  const head = name.match(/\b(igst|cgst|sgst)\b/i)?.[1].toLowerCase() as "igst" | "cgst" | "sgst" | undefined;
  if (!head || /paid|payment|late|interest|penalty/i.test(name)) return null;
  const rate = pct ? { rate: head === "igst" ? pct : pct * 2 } : {};
  if (/\binput\b/i.test(name)) return { role: `in_${head}` };
  if (/\brcm\b/i.test(name)) return /payable|output/i.test(name) ? { role: `rcm_${head}`, ...rate } : null;
  return /\boutput\b/i.test(name) ? { role: `out_${head}`, ...rate } : null;
}

export { stateName };
