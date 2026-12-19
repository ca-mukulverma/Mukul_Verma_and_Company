// Claude's part of the audit (plan J), the same way as GSTR-9 (src/lib/gstr9-claude.ts): no API key and no client data
// sent anywhere by the app. The desk makes a file; staff give it to Claude with the prompt shown; Claude's answer
// file is brought back and turned into issues for staff to confirm. Also the problem list for the client's accounts
// team (plan C-6), which MVC staff send themselves.
import { z } from "zod";
import { inr, normName, Tree } from "./books";
import { isOpen } from "./issues";
import type { AuditSettings, Finding, Issue, Masters } from "./types";

const unfence = (text: string) => text.trim().replace(/^```[a-z]*\s*/i, "").replace(/```\s*$/, "");

// ------------------------------------------------------------------ 1. ledger group review (plan H-3, J-3)

export const LEDGER_PROMPT = `You are helping a firm of Chartered Accountants in India with the internal audit of a client's books kept in Tally.

The attached JSON file (format "mvc-audit-ledgers-request") has:
- "client": the client's name and kind (proprietorship / company / firm).
- "ledgers": every ledger with its group, the group chain up to the primary group, its nature (asset / liability / income / expense) and its balance (debit +, credit -).

Find the ledgers that are probably in the wrong group, for example: a security deposit, loan or advance under expenses or income; a fixed asset (machine, vehicle, computer, furniture) under expenses; the proprietor's personal payments (household, school fees, LIC, income tax) under business expenses instead of Drawings; an income under expenses; a tax ledger (GST, TDS) outside Duties & Taxes; a bank account outside Bank Accounts; a party (debtor / creditor) under an income or expense group.

Rules:
1. Judge only from the ledger name, its group and its balance. Do not invent facts.
2. Leave out ledgers that are fine. Leave out doubtful ones unless the balance is large.
3. Say which group it should most likely be in, using Tally's group names.

Reply with one JSON file named ledger-review.json, and nothing else, in exactly this shape:
{
  "format": "mvc-audit-ledgers",
  "points": [ { "ledger": "Security Deposit - Landlord", "now": "Indirect Expenses", "should": "Deposits (Asset)", "why": "a refundable deposit is an asset", "severity": "high" } ],
  "notes": "anything else staff should look at"
}`;

export function ledgerRequest(m: Masters, s: AuditSettings, balances: Map<string, number>) {
  const t = new Tree(m);
  return {
    format: "mvc-audit-ledgers-request",
    client: { name: s.name, kind: s.kind },
    ledgers: m.ledgers.map((l) => ({ name: l.name, group: l.parent, chain: t.chain(l.name), nature: t.nature(l.name), balance: Math.round(balances.get(normName(l.name)) ?? l.closing ?? l.opening ?? 0) })),
  };
}

const LedgerAnswer = z.object({
  format: z.literal("mvc-audit-ledgers"),
  points: z.array(z.object({ ledger: z.string(), now: z.string().optional().default(""), should: z.string().optional().default(""), why: z.string().optional().default(""), severity: z.enum(["high", "medium", "low"]).optional().default("medium") })),
  notes: z.string().optional().default(""),
});

/** Claude's answer file -> findings (they become issues the reviewer can close if Claude was wrong). */
export function ledgerAnswer(text: string, m: Masters): { findings: Finding[]; notes: string; problem?: string } {
  let parsed: z.infer<typeof LedgerAnswer>;
  try {
    parsed = LedgerAnswer.parse(JSON.parse(unfence(text)));
  } catch {
    return { findings: [], notes: "", problem: "This is not Claude's ledger-review.json (format mvc-audit-ledgers)." };
  }
  const known = new Set(m.ledgers.map((l) => l.name.toLowerCase()));
  const findings = parsed.points
    .filter((p) => known.has(p.ledger.toLowerCase()))
    .map((p) => ({
      key: `ledgers:claude:${p.ledger.toLowerCase()}`,
      area: "ledgers" as const,
      check: "claude_group",
      severity: p.severity,
      title: "Ledger may be in the wrong group (Claude's review)",
      detail: `${p.ledger} is under ${p.now}; should probably be under ${p.should}: ${p.why}.`,
      party: p.ledger,
    }));
  return { findings, notes: parsed.notes };
}

// ------------------------------------------------------------------ 2. the problem list for the client's accounts team (plan C-6)

/** A message MVC staff send to the accounts team (WhatsApp / print). Hinglish, as the team is used to. */
/** The open points a problem list covers: the picked ones, else those of the chosen areas, else all. */
export function queryIssues(issues: Issue[], opts: { areas?: string[]; ids?: string[] }): Issue[] {
  return issues
    .filter(isOpen)
    .filter((i) => (opts.ids?.length ? opts.ids.includes(i.id) : true))
    .filter((i) => (opts.areas?.length ? opts.areas.includes(i.area) : true))
    .sort((a, b) => a.area.localeCompare(b.area) || (a.date ?? "").localeCompare(b.date ?? ""));
}

export function queryList(issues: Issue[], s: AuditSettings, opts: { areas?: string[]; ids?: string[]; by: string }): string {
  const list = queryIssues(issues, opts);
  const to = s.contacts[0]?.name ?? "Accounts team";
  const lines = list.map((i, n) => {
    const ref = [i.date, i.voucher ? `Vch ${i.voucher}` : "", i.party, i.amount ? inr(i.amount) : ""].filter(Boolean).join(", ");
    return `${n + 1}. ${i.title}${ref ? ` (${ref})` : ""}${i.detail ? `\n   ${i.detail}` : ""}`;
  });
  return [
    `${to} ji, namaste.`,
    `${s.name} ke audit mein ye points mile hain. Kripya har point ka reason / clarification bata dijiye:`,
    "",
    ...lines,
    "",
    `Dhanyawad,`,
    `${opts.by}, Mukul Verma & Co.`,
  ].join("\n");
}
