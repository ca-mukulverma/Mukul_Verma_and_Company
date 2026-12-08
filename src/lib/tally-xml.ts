// Reading TallyPrime's XML (an Export answer from its server on port 9000,
// or a Day Book exported from Tally as XML) into plain objects. Regular
// expressions, as in the Tally extension: Tally's XML is flat enough, and
// this runs on large files in the browser. Amounts: negative is debit.

export function unescapeXml(value: string) {
  return value
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// Removes nested lists so only the object's own fields remain
export function withoutLists(body: string) {
  let out = body;
  for (let i = 0; i < 8; i++) {
    const next = out.replace(/<([A-Z0-9_.]+\.LIST)\b[^>]*>[\s\S]*?<\/\1>/g, "").replace(/<[A-Z0-9_.]+\.LIST\b[^>]*\/>/g, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

export function field(body: string, tag: string) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(body);
  return m ? unescapeXml(m[1]).trim() : "";
}

export function attr(attrs: string, name: string) {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return m ? unescapeXml(m[1]).trim() : "";
}

export function amount(text: string) {
  const n = parseFloat(String(text).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export interface XmlObject {
  attrs: string;
  body: string;
  own: string;
  name: string;
}

export function objects(text: string, tag: string): XmlObject[] {
  const out: XmlObject[] = [];
  for (const m of text.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, "g"))) {
    const own = withoutLists(m[2]);
    out.push({ attrs: m[1], body: m[2], own, name: attr(m[1], "NAME") || field(own, "NAME") });
  }
  return out;
}

// Blocks of a list tag inside a body (not nested in another of the same tag)
export function blocks(body: string, tag: string): string[] {
  return [...body.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
}

export const tallyError = (text: string) => {
  const m = /<LINEERROR>([\s\S]*?)<\/LINEERROR>/.exec(text);
  return m ? unescapeXml(m[1]).trim() : null;
};

// "20250401" → "2025-04-01"; also "1-Apr-2025" as Tally's own export may have
const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
export function tallyDate(raw: string): string | null {
  const t = raw.trim();
  if (/^\d{8}$/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/.exec(t);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    const mm = MONTHS[m[2].toLowerCase()];
    return mm ? `${y}-${mm}-${m[1].padStart(2, "0")}` : null;
  }
  return null;
}
