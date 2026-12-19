import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// The books' ITC adjusted for the 2B bills ticked on the Next year tab:
// earlier years' ITC claimed this year (6A1) out, this year's ITC claimed
// next year (8C / 13) in. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));
const G = await jiti.import(path.join(root, "src/lib/gstr9.ts"));

const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0) => ({ taxable, igst: 0, cgst, sgst: cgst, cess: 0 });
const bill = (n, d, m, cgst) => ({ t: "inv", g: "23AAACR5055K1Z5", nm: "Supplier", n, d, m, av: true, h: h(cgst * 10, cgst) });

test("ticks adjust the books' ITC, period by period, with the bills as the reason", () => {
  const months = G.yearMonths(2025);
  const periods = months.map((m) => ({ key: m, months: [m], quarterly: false, label: m }));
  const prev = [bill("P1", "2025-03-20", "2025-04", 500), bill("P2", "2025-03-25", "2025-04", 100)];
  const next = [bill("N1", "2026-03-28", "2026-04", 300)];
  const detail = { gstr2b: { prevYear: prev, nextYear: next } };
  const state = W.emptyState();
  for (const m of months) state.books[m] = { itc: h(0, 4000) };
  state.claimed = { prev: [D.purchaseKey(prev[0]), D.purchaseKey(prev[1])], next: [D.purchaseKey(next[0])] };

  // Not ticked: nothing changes
  assert.deepEqual(W.autoBookAdds(state, detail, periods), []);

  state.booksAdjust = { prev: { by: "s", at: "2026-12-19T00:00:00.000Z" }, next: { by: "s", at: "2026-12-19T00:00:00.000Z" } };
  const autos = W.autoBookAdds(state, detail, periods);
  assert.equal(autos.length, 2);
  const out = autos.find((a) => a.auto === "prev");
  assert.equal(out.key, "2025-04", "in the month of this year's 2B");
  assert.equal(out.h.cgst, -600);
  assert.equal(out.bills.length, 2);
  assert.match(out.reason, /6A1/);
  const inn = autos.find((a) => a.auto === "next");
  assert.equal(inn.key, "2026-03", "in the month of the bill");
  assert.equal(inn.h.cgst, 300);

  const work = { ...state, autoBookAdds: autos };
  const books = W.booksYear(work, months);
  assert.equal(books.total.itc.cgst, 48000 - 600 + 300);
  // The typed books are not changed
  assert.equal(state.books["2025-04"].itc.cgst, 4000);

  // Only ticked bills count
  const one = W.autoBookAdds({ ...state, claimed: { prev: [D.purchaseKey(prev[0])], next: [] } }, detail, periods);
  assert.equal(one.length, 1);
  assert.equal(one[0].h.cgst, -500);

  // Books typed for the year: one line for the year
  const yearly = W.autoBookAdds({ ...state, booksMode: "yearly" }, detail, periods);
  assert.ok(yearly.every((a) => a.key === "year"));

  // Saved and read back: the ticks are kept, the worked-out lines are not
  const back = W.readState(JSON.parse(JSON.stringify({ ...work })));
  assert.ok(back.booksAdjust.prev);
  assert.equal(back.autoBookAdds, undefined);
});
