// A small XML reader for Tally's replies (docs/SG_DESK.md). Works the same in
// the browser and in Node (tests), so the SG Desk logic doesn't depend on
// DOMParser. Tally's XML is plain: elements, attributes, text, entities.

export interface XEl {
  tag: string;
  attrs: Record<string, string>;
  children: XEl[];
  text: string;
}

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function unescapeXml(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, v: string) => {
    if (v[0] === "#") {
      const n = v[1] === "x" || v[1] === "X" ? parseInt(v.slice(2), 16) : parseInt(v.slice(1), 10);
      try {
        return String.fromCodePoint(n);
      } catch {
        return "";
      }
    }
    return ENTITY[v] ?? m;
  });
}

export function escapeXml(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Same fixes as the desktop app's _clean_xml: control-character entities,
// stray '&' in names, <UDF:NAME> tags without a declared namespace, control
// characters
export function cleanXml(text: string): string {
  let t = text.replace(/&#(x[0-9a-fA-F]+|[0-9]+);/g, (m, v: string) => {
    const n = v[0] === "x" || v[0] === "X" ? parseInt(v.slice(1), 16) : parseInt(v, 10);
    return n === 9 || n === 10 || n === 13 || n >= 32 ? m : "";
  });
  t = t.replace(/&(?!#?\w+;)/g, "&amp;");
  t = t.replace(/<(\/?)([A-Za-z][\w.]*):(?=[A-Za-z_])/g, "<$1$2_");
  return t.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
}

export class XmlError extends Error {}

export function parseXml(input: string): XEl {
  const s = input;
  const root: XEl = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack: XEl[] = [root];
  let i = 0;
  const n = s.length;
  while (i < n) {
    const lt = s.indexOf("<", i);
    if (lt < 0) {
      stack[stack.length - 1].text += unescapeXml(s.slice(i));
      break;
    }
    if (lt > i) stack[stack.length - 1].text += unescapeXml(s.slice(i, lt));
    if (s.startsWith("<?", lt)) {
      const e = s.indexOf("?>", lt);
      i = e < 0 ? n : e + 2;
      continue;
    }
    if (s.startsWith("<!--", lt)) {
      const e = s.indexOf("-->", lt);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (s.startsWith("<![CDATA[", lt)) {
      const e = s.indexOf("]]>", lt);
      stack[stack.length - 1].text += s.slice(lt + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (s.startsWith("<!", lt)) {
      const e = s.indexOf(">", lt);
      i = e < 0 ? n : e + 1;
      continue;
    }
    // find the end of the tag, outside quotes
    let j = lt + 1;
    let q = "";
    while (j < n) {
      const c = s[j];
      if (q) {
        if (c === q) q = "";
      } else if (c === '"' || c === "'") q = c;
      else if (c === ">") break;
      j++;
    }
    if (j >= n) throw new XmlError("Unclosed tag");
    const body = s.slice(lt + 1, j);
    i = j + 1;
    if (body[0] === "/") {
      const name = body.slice(1).trim();
      // close up to the matching element (tolerates a missing close tag)
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClose = body.endsWith("/");
    const inner = selfClose ? body.slice(0, -1) : body;
    const m = /^([^\s/>]+)/.exec(inner);
    if (!m) throw new XmlError("Bad tag");
    const el: XEl = { tag: m[1], attrs: {}, children: [], text: "" };
    const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    const rest = inner.slice(m[1].length);
    let a: RegExpExecArray | null;
    while ((a = re.exec(rest))) el.attrs[a[1]] = unescapeXml(a[3] ?? a[4] ?? "");
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
  }
  const top = root.children.find((c) => c.tag) ?? null;
  if (!top) throw new XmlError("No XML element");
  return top;
}

// ── finding things (like ElementTree's find / iter) ──────────────────────────

export function child(el: XEl | null | undefined, tag: string): XEl | null {
  if (!el) return null;
  for (const c of el.children) if (c.tag === tag) return c;
  return null;
}

export function children(el: XEl | null | undefined, tag: string): XEl[] {
  return el ? el.children.filter((c) => c.tag === tag) : [];
}

export function descendant(el: XEl | null | undefined, tag: string): XEl | null {
  if (!el) return null;
  for (const c of el.children) {
    if (c.tag === tag) return c;
    const d = descendant(c, tag);
    if (d) return d;
  }
  return null;
}

// Every element with this tag, the element itself included, document order
export function iter(el: XEl | null | undefined, tag: string): XEl[] {
  const out: XEl[] = [];
  const walk = (e: XEl) => {
    if (e.tag === tag) out.push(e);
    for (const c of e.children) walk(c);
  };
  if (el) walk(el);
  return out;
}

// Text of the first direct child with this tag, else the first nested one
export function t(el: XEl | null | undefined, tag: string, dflt = ""): string {
  if (!el) return dflt;
  const c = child(el, tag) ?? descendant(el, tag);
  if (!c) return dflt;
  const v = c.text.trim();
  return v || (c.children.length ? dflt : v || dflt);
}

export function hasDescendant(el: XEl | null | undefined, tag: string) {
  return !!descendant(el, tag);
}

// The element back as text (kept short, for showing samples)
export function toXml(el: XEl, max = 4000): string {
  let out = "";
  const walk = (e: XEl) => {
    if (out.length > max) return;
    const attrs = Object.entries(e.attrs)
      .map(([k, v]) => ` ${k}="${escapeXml(v)}"`)
      .join("");
    out += `<${e.tag}${attrs}>${escapeXml(e.text.trim())}`;
    for (const c of e.children) walk(c);
    out += `</${e.tag}>`;
  };
  walk(el);
  return out.slice(0, max);
}
