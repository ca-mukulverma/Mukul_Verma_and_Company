// Small helpers shared by the SG Desk logic (docs/SG_DESK.md)

// Rupees to 2 places (half away from zero, as people round money)
export function r2(v: unknown): number {
  const n = Number(v ?? 0) || 0;
  const x = Math.round(Math.abs(n) * 100 + 1e-7) / 100;
  return n < 0 ? -x : x;
}

export function round(v: number, places: number): number {
  const f = 10 ** places;
  const x = Math.round(Math.abs(v) * f + 1e-7) / f;
  return v < 0 ? -x : x;
}

export const f2 = (v: unknown) => (Number(v ?? 0) || 0).toFixed(2);

// Python's "{:g}" for a GST rate: 18 -> "18", 2.5 -> "2.5"
export function rkey(r: unknown): string {
  const n = Number(r ?? 0) || 0;
  return Number.isInteger(n) ? String(n) : String(round(n, 4));
}

// "Rs. 1,234.50"
export function inr(v: unknown): string {
  return `Rs. ${(Number(v ?? 0) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function money(v: unknown): string {
  return (Number(v ?? 0) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// 2026-04-05 -> 05-04-2026
export function dmy(iso: unknown): string {
  const s = String(iso ?? "");
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : s;
}

export function todayIso(): string {
  // India time, so a late-evening entry gets the right day
  const d = new Date(Date.now() + 330 * 60_000);
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function stampDmy(): string {
  return dmy(todayIso());
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthShort = (i: number) => MONTHS[i];

// "2026-04" -> "April 2026"
export function monthName(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym || "");
  if (!m) return ym || "";
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[Number(m[2]) - 1]} ${m[1]}`;
}

// A counter that keeps first-seen order on ties (like Python's Counter)
export class Counter<K = string> {
  private m = new Map<K, number>();
  add(k: K, n = 1) {
    this.m.set(k, (this.m.get(k) ?? 0) + n);
  }
  get(k: K) {
    return this.m.get(k) ?? 0;
  }
  get size() {
    return this.m.size;
  }
  keys() {
    return [...this.m.keys()];
  }
  entries() {
    return [...this.m.entries()];
  }
  total() {
    let s = 0;
    for (const v of this.m.values()) s += v;
    return s;
  }
  update(other: Counter<K>) {
    for (const [k, v] of other.entries()) this.add(k, v);
  }
  mostCommon(n?: number): [K, number][] {
    const e = this.entries();
    // stable: equal counts keep insertion order
    const sorted = e.map((x, i) => [x, i] as const).sort((a, b) => b[0][1] - a[0][1] || a[1] - b[1]).map((x) => x[0]);
    return n === undefined ? sorted : sorted.slice(0, n);
  }
  top(dflt: K): K {
    return this.m.size ? this.mostCommon(1)[0][0] : dflt;
  }
}

// A map of counters, created on first use
export class Counters<K = string> {
  private m = new Map<string, Counter<K>>();
  of(k: string): Counter<K> {
    let c = this.m.get(k);
    if (!c) {
      c = new Counter<K>();
      this.m.set(k, c);
    }
    return c;
  }
  has(k: string) {
    return this.m.has(k);
  }
  keys() {
    return [...this.m.keys()];
  }
}

export function newId(): string {
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${Date.now().toString(36)}${rnd}`;
}
