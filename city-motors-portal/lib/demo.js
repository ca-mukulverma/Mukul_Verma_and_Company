// Made-up data in the same shape as a Tally read, to show the portal without Tally.
// Every name and figure here is invented.

const PREFIX = ["Shree", "New", "Jai", "Om", "Royal", "Star", "Sai", "Laxmi", "National", "Raj", "Ganesh", "Krishna", "Bharat", "Modern", "Prince", "Durga", "Balaji", "Ambika", "Super", "Maa"];
const MIDDLE = ["Auto", "Motor", "Car Care", "Automobiles", "Auto Parts", "Garage", "Car Point", "Service Centre", "Motor Works", "Auto Spares"];
const AREA = {
  govindpura: ["Govindpura", "Ashoka Garden", "BHEL", "Piplani", "Anand Nagar", "Ayodhya Bypass", "Raisen Road", "Kolar", "MP Nagar", "Karond", "Bairagarh", "Mandideep", "Sehore", "Vidisha"],
  gwalior: ["Lashkar", "Morar", "Thatipur", "City Centre", "Gola Ka Mandir", "Hazira", "Dabra", "Bhind", "Morena", "Shivpuri", "Datia", "Padav", "Kampoo", "Bahodapur"],
};

function rng(seed) {
  let s = 0;
  for (const ch of seed) s = (s * 31 + ch.charCodeAt(0)) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round2 = (n) => Math.round(n * 100) / 100;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

export function demoSnapshot(company, period) {
  const r = rng(company.id);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const used = new Set();
  const ledgers = [];
  let billNo = 1;
  let rcptNo = 1;
  let cnNo = 1;
  const to = period.to > today() ? today() : period.to;

  company.groups.forEach((salesman, si) => {
    const strength = 0.7 + r() * 0.7; // some salesmen sell more
    const discipline = 0.75 + r() * 0.22; // some recover better
    const partyCount = 12 + Math.floor(r() * 9);
    for (let p = 0; p < partyCount; p++) {
      let name;
      do name = `${pick(PREFIX)} ${pick(MIDDLE)}, ${pick(AREA[company.id] ?? AREA.govindpura)}`;
      while (used.has(name));
      used.add(name);
      const size = (0.3 + r() * 1.7) * strength; // bigger and smaller parties
      const payDays = 7 + Math.floor(r() * 50);
      const payer = r() < 0.18 ? 0.35 + r() * 0.35 : discipline * (0.85 + r() * 0.2); // a few slow payers
      const opening = round2(r() < 0.8 ? 5000 + r() * 120000 * size : 0);
      const entries = [];
      let due = opening;
      let nextPay = addDays(period.from, Math.floor(r() * payDays));
      for (let d = period.from; d <= to; d = addDays(d, 1)) {
        const dow = new Date(d).getUTCDay();
        if (dow === 0) continue;
        const month = Number(d.slice(5, 7));
        const season = month === 10 || month === 11 ? 1.25 : month === 3 ? 1.2 : month === 6 || month === 7 ? 0.85 : 1;
        if (r() < 0.13 * size * season) {
          const taxable = round2((3000 + r() * 42000) * Math.max(0.5, size));
          const gross = round2(taxable * 1.18);
          entries.push({ d, t: "Sales GST", b: "sales", n: `CM/${company.id.slice(0, 3).toUpperCase()}/${billNo++}`, p: r() < 0.6 ? "Sales @ 18% (Spares)" : "Sales @ 28% (Spares)", dr: gross, cr: 0, tx: taxable });
          due += gross;
          if (r() < 0.04) {
            const ret = round2(gross * (0.05 + r() * 0.3));
            entries.push({ d: addDays(d, 2) <= to ? addDays(d, 2) : d, t: "Credit Note", b: "credit note", n: `CN/${cnNo++}`, p: "Sales Return", dr: 0, cr: ret, r: "Parts returned" });
            due -= ret;
          }
        }
        if (d >= nextPay && due > 1000) {
          const amount = round2(Math.min(due, due * payer * (0.6 + r() * 0.5)));
          const rounded = Math.round(amount / 500) * 500 || amount;
          const mode = r() < 0.55 ? "HDFC Bank A/c" : r() < 0.6 ? "Cash" : "SBI Current A/c";
          entries.push({ d, t: "Receipt", b: "receipt", n: `R/${rcptNo++}`, p: mode, dr: 0, cr: rounded, r: mode === "Cash" ? `Cash collected by ${salesman}` : "Received by NEFT/UPI" });
          due -= rounded;
          nextPay = addDays(d, Math.max(3, Math.round(payDays * (0.6 + r() * 0.8))));
        }
        if (r() < 0.002 && due > 5000) {
          const disc = round2(due * 0.01);
          entries.push({ d, t: "Journal", b: "journal", n: `J/${si}${p}`, p: "Discount Allowed", dr: 0, cr: disc, r: "Cash discount" });
          due -= disc;
        }
      }
      entries.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
      const closing = round2(opening + entries.reduce((s, e) => s + e.dr - e.cr, 0));
      ledgers.push({ name, salesman, subGroup: "", opening, closing, entries });
    }
  });
  return { readAt: new Date().toISOString(), from: period.from, to, missingGroups: [], ledgers, demo: true };
}

// Monthly targets a little above what each salesman usually does
export function demoTargets(companies, snapshots) {
  const targets = {};
  for (const c of companies) {
    const snap = snapshots[c.id];
    if (!snap) continue;
    for (const salesman of c.groups) {
      const id = `${c.id}:${salesman}`;
      const byMonth = {};
      for (const l of snap.ledgers.filter((x) => x.salesman === salesman)) {
        for (const e of l.entries) {
          const m = e.d.slice(0, 7);
          byMonth[m] ??= { s: 0, r: 0 };
          if (e.b === "sales") byMonth[m].s += e.dr;
          if (e.b === "receipt") byMonth[m].r += e.cr;
        }
      }
      const ms = Object.keys(byMonth).sort();
      const avgS = ms.reduce((s, m) => s + byMonth[m].s, 0) / (ms.length || 1);
      const avgR = ms.reduce((s, m) => s + byMonth[m].r, 0) / (ms.length || 1);
      const lakh = (n) => Math.round(n / 50000) * 50000;
      targets[id] = {};
      for (const m of ms) targets[id][`month:${m}`] = { sales: lakh(avgS * 1.1), recovery: lakh(avgR * 1.1) };
      const [y, mo] = today().split("-").map(Number);
      const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
      targets[id][`month:${next}`] = { sales: lakh(avgS * 1.1), recovery: lakh(avgR * 1.1) };
    }
  }
  return targets;
}
