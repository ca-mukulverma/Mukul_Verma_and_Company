// Reads a company's salesman groups, their party ledgers and the vouchers on
// them from TallyPrime, over Tally's XML server (F1 > Settings > Connectivity >
// "TallyPrime acts as" Server or Both, port 9000).
//
// Only Export requests are sent: nothing is ever written into Tally.

const round2 = (n) => Math.round(n * 100) / 100;
const key = (name) => String(name ?? "").trim().toLowerCase();
const tallyDay = (day) => day.replace(/-/g, ""); // 2026-04-01 -> 20260401
const isoDay = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

function unescapeXml(text) {
  return String(text)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

const escapeXml = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

async function post({ host, port }, xml, timeoutMs = 180_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res;
    try {
      res = await fetch(`http://${host}:${port}`, {
        method: "POST",
        headers: { "Content-Type": "text/xml;charset=utf-8" },
        body: xml,
        signal: controller.signal,
      });
    } catch (error) {
      if (error.name === "AbortError") throw new Error(`Tally did not answer within ${Math.round(timeoutMs / 1000)} s`);
      throw new Error(`Tally is not reachable at ${host}:${port}. Is TallyPrime open, with Connectivity set to Server on port ${port}?`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    // Tally may answer in UTF-16
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
    return buf.toString("utf8");
  } finally {
    clearTimeout(timer);
  }
}

function checkError(text) {
  const lineError = /<LINEERROR>([\s\S]*?)<\/LINEERROR>/.exec(text);
  if (lineError) throw new Error(`Tally: ${unescapeXml(lineError[1]).trim()}`);
}

// Removes nested lists (bill allocations, bank details...) so only the object's own fields remain
function withoutLists(body) {
  let out = body;
  for (let i = 0; i < 6; i++) {
    const next = out.replace(/<([A-Z0-9_.]+\.LIST)\b[^>]*>[\s\S]*?<\/\1>/g, "").replace(/<[A-Z0-9_.]+\.LIST\b[^>]*\/>/g, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

function field(body, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(body);
  return m ? unescapeXml(m[1]).trim() : "";
}

function attr(attrs, name) {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return m ? unescapeXml(m[1]).trim() : "";
}

// Tally amounts: negative is debit
function money(text) {
  const n = parseFloat(String(text).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function objects(text, tag) {
  const out = [];
  for (const m of text.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, "g"))) {
    const own = withoutLists(m[2]);
    out.push({ attrs: m[1], body: m[2], own, name: attr(m[1], "NAME") || field(own, "NAME") });
  }
  return out;
}

async function exportCollection(tally, company, type, fetchList, from, to) {
  const xml =
    "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>CMPortal</ID></HEADER>" +
    "<BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>" +
    (company ? `<SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>` : "") +
    (from ? `<SVFROMDATE TYPE="Date">${tallyDay(from)}</SVFROMDATE><SVTODATE TYPE="Date">${tallyDay(to)}</SVTODATE>` : "") +
    "</STATICVARIABLES><TDL><TDLMESSAGE>" +
    `<COLLECTION NAME="CMPortal" ISMODIFY="No"><TYPE>${type}</TYPE><FETCH>${fetchList}</FETCH></COLLECTION>` +
    "</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>";
  const text = await post(tally, xml);
  checkError(text);
  return text;
}

// The companies open in TallyPrime right now
export async function openCompanies(tally) {
  const text = await exportCollection(tally, null, "Company", "Name");
  const found = new Set();
  for (const m of text.matchAll(/<COMPANY\s+NAME="([^"]*)"/g)) found.add(unescapeXml(m[1]).trim());
  for (const c of objects(text, "COMPANY")) if (c.name) found.add(c.name);
  found.delete("");
  return [...found];
}

// The groups of a company (name and parent), to check the salesman groups
export async function companyGroups(tally, company) {
  const text = await exportCollection(tally, company, "Group", "Name, Parent");
  return objects(text, "GROUP").map((g) => ({ name: g.name, parent: field(g.own, "PARENT") }));
}

function months(from, to) {
  const out = [];
  let [y, m] = from.split("-").map(Number);
  for (;;) {
    const start = `${y}-${String(m).padStart(2, "0")}-01`;
    if (start > to) break;
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    out.push({ from: start < from ? from : start, to: end < to ? end : to });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

// Everything under `rootName` (the group itself and its sub-groups, any depth)
function groupsUnder(allGroups, rootName) {
  const inside = new Set([key(rootName)]);
  for (let added = true; added; ) {
    added = false;
    for (const g of allGroups) {
      if (!inside.has(key(g.name)) && inside.has(key(g.parent))) {
        inside.add(key(g.name));
        added = true;
      }
    }
  }
  return inside;
}

// The base type (Sales, Receipt, Credit Note, Journal...) of every voucher type,
// so a voucher type made by the user ("Sales GST", "Cash Receipt") is counted right
function baseTypes(voucherTypes) {
  const BASE = ["sales", "receipt", "credit note", "debit note", "journal", "payment", "contra", "purchase"];
  const parent = new Map(voucherTypes.map((v) => [key(v.name), v.parent]));
  const out = new Map();
  for (const v of voucherTypes) {
    let cur = v.name;
    for (let i = 0; i < 10; i++) {
      if (BASE.includes(key(cur))) break;
      const p = parent.get(key(cur));
      if (!p || key(p) === key(cur)) break;
      cur = p;
    }
    out.set(key(v.name), BASE.includes(key(cur)) ? key(cur) : "other");
  }
  return out;
}

/**
 * Reads one company.
 * @param tally   { host, port }
 * @param company { name: "City Motors Govindpura 2023", groups: ["Amar", ...] }
 * @param period  { from: "2025-04-01", to: "2026-12-02", vouchersFrom?: "2026-11-01" }
 *                 vouchersFrom: read only the vouchers from this day (a quick update;
 *                 the opening balances are then as on that day)
 * @param onProgress optional (message) => void
 */
export async function readCompany(tally, company, period, onProgress = () => {}) {
  const readAt = new Date().toISOString();
  const open = await openCompanies(tally);
  if (!open.some((c) => key(c) === key(company.name))) {
    throw new Error(`The company "${company.name}" is not open in TallyPrime.` + (open.length ? ` Open now: ${open.join(", ")}.` : " No company is open."));
  }

  onProgress("Reading groups");
  const groupText = await exportCollection(tally, company.name, "Group", "Name, Parent, ReservedName", period.from, period.to);
  const allGroups = objects(groupText, "GROUP").map((g) => ({
    name: g.name,
    parent: field(g.own, "PARENT"),
    reserved: attr(g.attrs, "RESERVEDNAME") || field(g.own, "RESERVEDNAME"),
  }));

  // Each salesman group (by the name given), and its sub-groups
  const salesmanOfGroup = new Map(); // group key -> salesman group name as in Tally
  const missing = [];
  for (const wanted of company.groups) {
    const g = allGroups.find((x) => key(x.name) === key(wanted));
    if (!g) {
      missing.push(wanted);
      continue;
    }
    for (const k of groupsUnder(allGroups, g.name)) if (!salesmanOfGroup.has(k)) salesmanOfGroup.set(k, g.name);
  }
  if (missing.length === company.groups.length) {
    throw new Error(`None of the salesman groups (${company.groups.join(", ")}) was found in "${company.name}".`);
  }

  const salesRoot = allGroups.find((g) => key(g.reserved) === "sales accounts") ?? allGroups.find((g) => key(g.name) === "sales accounts");
  const salesGroups = salesRoot ? groupsUnder(allGroups, salesRoot.name) : new Set();

  onProgress("Reading voucher types");
  const vtText = await exportCollection(tally, company.name, "VoucherType", "Name, Parent", period.from, period.to);
  const vtBase = baseTypes(objects(vtText, "VOUCHERTYPE").map((v) => ({ name: v.name, parent: field(v.own, "PARENT") })));

  onProgress("Reading ledgers");
  const ledgerText = await exportCollection(tally, company.name, "Ledger", "Name, Parent, ClosingBalance", period.from, period.to);
  const parties = new Map(); // ledger key -> party
  const incomeLedgers = new Set();
  for (const l of objects(ledgerText, "LEDGER")) {
    if (!l.name) continue;
    const parent = field(l.own, "PARENT");
    if (salesGroups.has(key(parent))) incomeLedgers.add(key(l.name));
    const salesman = salesmanOfGroup.get(key(parent));
    if (!salesman) continue;
    parties.set(key(l.name), {
      name: l.name,
      salesman,
      subGroup: key(parent) === key(salesman) ? "" : parent,
      closing: round2(-money(field(l.own, "CLOSINGBALANCE"))), // + is receivable (debit)
      entries: [],
    });
  }

  const seen = new Set();
  const vouchersFrom = period.vouchersFrom && period.vouchersFrom > period.from ? period.vouchersFrom : period.from;
  for (const m of months(vouchersFrom, period.to)) {
    onProgress(`Reading vouchers ${m.from.slice(0, 7)}`);
    const text = await exportCollection(
      tally,
      company.name,
      "Voucher",
      "Date, VoucherTypeName, VoucherNumber, Narration, IsCancelled, IsOptional, IsDeleted, MasterId, AllLedgerEntries.LedgerName, AllLedgerEntries.Amount, LedgerEntries.LedgerName, LedgerEntries.Amount",
      m.from,
      m.to
    );
    for (const v of objects(text, "VOUCHER")) {
      const own = v.own;
      const rawDate = field(own, "DATE");
      if (!/^\d{8}$/.test(rawDate)) continue;
      const date = isoDay(rawDate);
      if (date < m.from || date > m.to) continue;
      if (/^yes$/i.test(field(own, "ISCANCELLED")) || /^yes$/i.test(field(own, "ISOPTIONAL")) || /^yes$/i.test(field(own, "ISDELETED"))) continue;
      const lines = (tag) =>
        [...v.body.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))]
          .map((x) => withoutLists(x[1]))
          .map((b) => ({ ledger: field(b, "LEDGERNAME"), amount: money(field(b, "AMOUNT")) }))
          .filter((e) => e.ledger);
      let entries = lines("ALLLEDGERENTRIES\\.LIST");
      if (!entries.length) entries = lines("LEDGERENTRIES\\.LIST");
      if (!entries.length || !entries.some((e) => parties.has(key(e.ledger)))) continue;

      const type = field(own, "VOUCHERTYPENAME") || attr(v.attrs, "VCHTYPE");
      const number = field(own, "VOUCHERNUMBER");
      const id = field(own, "MASTERID") || attr(v.attrs, "REMOTEID") || `${date}|${type}|${number}|${entries.map((e) => `${e.ledger}:${e.amount}`).join(",")}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const narration = field(own, "NARRATION").replace(/\s+/g, " ").slice(0, 300);
      const base = vtBase.get(key(type)) ?? "other";
      // Taxable value: the lines to the income ledgers (Sales Accounts)
      const taxable = round2(entries.filter((e) => incomeLedgers.has(key(e.ledger))).reduce((s, e) => s + e.amount, 0));

      const nets = new Map();
      for (const e of entries) if (parties.has(key(e.ledger))) nets.set(key(e.ledger), round2((nets.get(key(e.ledger)) ?? 0) - e.amount));
      const partyCount = [...nets.values()].filter(Boolean).length;
      for (const [k, net] of nets) {
        if (!net) continue;
        const party = parties.get(k);
        const other = entries.find((e) => key(e.ledger) !== k && (net > 0 ? e.amount > 0 : e.amount < 0)) ?? entries.find((e) => key(e.ledger) !== k);
        party.entries.push({
          d: date,
          t: type,
          b: base,
          n: number,
          p: other?.ledger ?? party.name,
          dr: net > 0 ? net : 0,
          cr: net < 0 ? -net : 0,
          // taxable value of a bill, shared out if one voucher bills more than one party
          ...(taxable && partyCount === 1 && { tx: Math.abs(taxable) }),
          ...(narration && { r: narration }),
        });
      }
    }
  }

  const ledgers = [];
  for (const p of parties.values()) {
    p.entries.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
    const moved = p.entries.reduce((s, e) => s + e.dr - e.cr, 0);
    ledgers.push({ ...p, opening: round2(p.closing - moved) });
  }
  return { readAt, from: vouchersFrom, to: period.to, missingGroups: missing, ledgers };
}
