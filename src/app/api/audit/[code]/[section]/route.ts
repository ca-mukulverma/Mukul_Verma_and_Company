import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { gunzipSync } from "zlib";
import { downloadUrl, readJson, readObject, uploadUrl, viewUrl, writeJson } from "@/lib/r2";
import { askPcs, health, lastAsk, latestAgent } from "@/lib/audit/agent";
import { autoCheck, type AutoRun } from "@/lib/audit/auto";
import { complianceDocs } from "@/lib/audit/compliance-src";
import { checkTb, claudeFile, loadAudited, OPENING_PROMPT, runOpening, saveClaudeAnswer, type OpeningResult } from "@/lib/audit/opening-desk";
import { closeRcm, gstMonth, gstr1Year, mail2b, materialityOf, onMargFile, refresh2b, runParties, saveRemark, syncGstPoints, type PartyRun, type SentMail } from "@/lib/audit/gst-desk";
import { onVisitList } from "@/lib/audit/categories";
import { clientReport, clientReportDoc } from "@/lib/audit/clientreport";
import { safeFile, shareExcel, sharePdf, type ShareDoc } from "@/lib/audit/export";
import { followUps, makeFollowUp, markRead, sendFollowUp, yesterday } from "@/lib/audit/followup-desk";
import { margTallyFrom, margTallyOf, refreshMargTally } from "@/lib/audit/margtally-desk";
import { followUpText } from "@/lib/audit/followup";
import { newLedgerRows, type LedgerRegister } from "@/lib/audit/newledgers";
import { logSent, mailDoc } from "@/lib/audit/share";
import { pulledOn, validVoucher } from "@/lib/audit/sync";
import { allBalances, balanceOn, monthsBetween, normName, r2, Tree } from "@/lib/audit/books";
import { cashCountDifference, cashLedgers } from "@/lib/audit/cash";
import { LEDGER_PROMPT, ledgerAnswer, ledgerRequest, queryList } from "@/lib/audit/claude";
import { guessMonth, safeName } from "@/lib/audit/files";
import { allowed, awaitingVerdict, handover, manualIssue, newId, syncFindings, visitOrder, type Action, type HandoverSheet } from "@/lib/audit/issues";
import { checklist, docRegister, FILE_KINDS, missingFiles, type FileEntry, type FileKind, type FileRead, type Report15 } from "@/lib/audit/report";
import { lastWindow, makeReport, notifyPush, sendReport } from "@/lib/audit/notify";
import { CHECK_AREAS, withDefaults } from "@/lib/audit/settings";
import {
  actOn, addCashCount, auditFrom, addFile, addIssue, bad, cashCounts, fileIndex, forClient, handovers, issuesOf, K, lastRun, ledgerRegister, loadBooks, makeVouching,
  markFullDone, markVouch, read, storeMasters, storeVouchers, vouchIssues, reportsOf, runFor, saveSnapshot, saveVisit, syncState, update, visitsOf, vouchingLists, vouchingOf,
} from "@/lib/audit/server";
import { AREAS, DENOMINATIONS, VOUCH_PROBLEMS, type Area, type AuditSettings, type CashCount, type Issue, type Masters, type Visit } from "@/lib/audit/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// One client's Audit Desk (docs/AUDIT_DESK.md). /api/audit/<CODE>/<section>:
//   overview  GET            agent health, last pull, counts, files missing, SOP checklist
//   settings  GET / PUT      client settings (PUT: Admin)
//   run       GET / POST     the last run's workings / run the checks for a period
//   issues    GET / POST     the issue list / an action on issues (done, not done, verdict, push, ask ...)
//             PUT            add an issue by hand (found on a visit)
//   vouching  GET / POST / PATCH   cash vouching lists / make one / staff marks
//   cash      GET / POST     cash counts (with the books' cash now) / save a count
//   visit     GET / POST     visits / start or finish one
//   files     GET / POST / PUT / PATCH   file list / upload link / register an upload / change month, kind, bank
//   view      GET ?key=      a link to open a file
//   reports   GET / POST     15-day reports / make (and send) one now
//   handover  GET / POST / PATCH   handover sheets / hand over to a new staff member (Admin) / note, mark read
//   pull      POST           "Check now": the PCs act within ~3 minutes (pull, documents, checks)
//   snapshot  POST           keep the ledger snapshot for an audit date
//   claude    GET / POST     the ledger-review file and prompt / Claude's answer
//   query     POST           the problem list text for the client's accounts team (staff send it)
//   update    POST           approve the newest agent version (clients on "ask"): every PC installs it
//   import    POST           Admin: load a Tally export made with `MVCAuditAgent.exe export` (testing on a copy)
//   gst       GET ?month     the GST tab: 2B lists, RCM, 3B and GSTR-1 workings, filed GSTR-1 vs Marg, Marg changes,
//                            Marg vs Tally bill by bill (POST action "marg-tally" compares now)
//             POST           refresh the 2B lists / close a month's RCM / mail 2B bills to the client's staff
//   parties   GET / POST     the debtors / creditors review (POST runs it now)
//   opening   GET / POST     last year's finalised (audited) books against the client's Tally: entries to add / delete /
//                            change, ledger closings, the finalised trial balance; ?claude=1 the file for Claude
//   gst-year  GET ?fy        GSTR-1 month by month: books against the filed return, and each month's reason
//   ledgers-new GET / PUT    New Ledgers: ledgers created in Tally since the desk began watching / staff's GST, RCM, TDS marks
//   export    POST           any table as Excel or PDF (the file comes back)
//   share     POST           any table mailed from "Audit-CA Mukul Verma" (only when staff press Send)
//   whatsapp  POST           note that staff sent something on WhatsApp (the app only opens WhatsApp with the text)
//   followup  GET / POST     the daily report (a date or a range): list / prepare, mark read, send (email) or note sent on WhatsApp
//   client-report GET / POST the report to the client for a period: queries and their status (POST: PDF / Excel / mail)

type Ctx = { params: Promise<{ code: string; section: string }> };
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const prevYm = (d: string) => { const [y, m] = d.slice(0, 7).split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
const json = async (req: NextRequest) => req.json().catch(() => null);
const writes = (role: string) => role !== "viewer";
const cellZ = z.union([z.string().max(4000), z.number(), z.null()]).optional();
const DOC = z.object({
  title: z.string().min(1).max(200),
  subtitle: z.string().max(300).optional(),
  intro: z.array(z.string().max(4000)).max(10).optional(),
  sections: z.array(z.object({ title: z.string().max(300).optional(), note: z.string().max(1000).optional(), head: z.array(z.string().max(100)).max(30), rows: z.array(z.array(cellZ).max(30)).max(20000) })).min(1).max(20),
});
async function fileResponse(format: "xlsx" | "pdf", doc: ShareDoc) {
  const name = safeFile(`${doc.title}${doc.subtitle ? " - " + doc.subtitle : ""}`);
  const body = format === "pdf" ? sharePdf(doc) : await shareExcel(doc);
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Content-Type": format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name}.${format}"`,
    },
  });
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const { code, section } = await ctx.params;
  return forClient(code, async (who, s) => {
    const q = req.nextUrl.searchParams;
    switch (section) {
      case "overview": {
        const [st, files, issues, run, cash, visits, m] = await Promise.all([syncState(code), fileIndex(code), issuesOf(code, { settings: s }), lastRun(code), cashCounts(code), visitsOf(code), read<Masters | null>(K.masters(code), null)]);
        const banks = m ? (() => { const t = new Tree(m); return m.ledgers.filter((l) => t.isBank(l.name)).map((l) => l.name); })() : [];
        const month = q.get("month") ?? new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 7);
        const vl = (await vouchingLists(code)).filter((v) => v.from.slice(0, 7) <= month && v.to.slice(0, 7) >= month);
        const vouch = vl.length ? await vouchingOf(code, vl[0].from, vl[0].to) : null;
        const open = issues.filter((i) => i.status !== "closed" && onVisitList(i));
        return NextResponse.json({
          who, settings: s, state: { lastPull: st.lastPull, lastPullPc: st.lastPullPc, fullDone: st.fullDone, months: st.months, log: st.log.slice(0, 20), today: pulledOn(st, today()), days: st.days ?? {} },
          agent: await health(code, st.lastPull, st.lastPullPc),
          company: m?.company ?? null, banks, ledgerCount: m?.ledgers.length ?? 0, mastersAt: m?.at ?? null, cashLedgers: m ? cashLedgers({ masters: m, vouchers: [] }) : [],
          counts: { open: open.length, high: open.filter((i) => i.severity === "high").length, notDone: open.filter((i) => i.status === "not_done").length, awaitingVerdict: awaitingVerdict(issues).length, pushed: open.filter((i) => i.pushed).length },
          // a 2B / filed GSTR-1 already kept in Compliance counts as there
          missing: missingFiles([...files, ...(await complianceDocs(code, s.gstin).catch(() => [])).map((d) => ({ key: d.key, name: d.name, kind: (d.kind === "2b" ? "gstr2b" : "gstr1_json") as FileKind, month: d.month, size: 0, sha256: "", from: "Compliance", at: d.at }))], s, month, banks), month,
          checklist: checklist({
            vouched: vouch ? { total: vouch.lines.length, marked: vouch.lines.filter((l) => l.mark).length } : null,
            cashCounted: cash.some((c) => c.at.slice(0, 7) === month || c.at.slice(0, 7) > month),
            ran: run && run.from.slice(0, 7) <= month && run.to.slice(0, 7) >= month ? run.ran : [],
            skipped: run?.skipped ?? [],
            margDone: !!run && run.ran.includes("gst") && !run.skipped.some((x) => /Marg/.test(x.why)),
          }),
          lastRun: run ? { at: run.at, from: run.from, to: run.to, by: run.by, findings: run.findings.length, skipped: run.skipped, problems: run.problems } : null,
          lastVisit: visits[0] ?? null, lastCash: cash[0] ?? null,
          updates: { latest: await latestAgent(code).catch(() => null) },
          auto: await read<AutoRun | null>(K.auto(code), null),
          ask: await lastAsk(code),
          areas: AREAS, checkAreas: CHECK_AREAS, problems: VOUCH_PROBLEMS, denominations: DENOMINATIONS, fileKinds: FILE_KINDS,
        });
      }
      case "settings":
        return NextResponse.json({ settings: s, materiality: await materialityOf(code, s).catch(() => null) });
      case "gst": {
        const month = q.get("month") ?? prevYm(today());
        if (!/^\d{4}-\d{2}$/.test(month)) return bad("Bad month");
        const [g, mails, margTally] = await Promise.all([gstMonth(code, s, month), read<SentMail[]>(K.mails(code), []), margTallyOf(code)]);
        return NextResponse.json({ ...g, margTally: margTallyFrom(margTally, auditFrom(s)), auditFrom: auditFrom(s), software: s.software, mails: mails.slice(0, 30), contacts: s.contacts.filter((c) => c.email) });
      }
      case "parties":
        return NextResponse.json({ run: await read<PartyRun | null>(K.parties(code), null) });
      case "opening": {
        if (q.get("claude")) {
          const f = await claudeFile(code);
          if (!f) return bad("Run the opening check first", 404);
          return NextResponse.json({ ...f, prompt: OPENING_PROMPT });
        }
        return NextResponse.json({ result: await read<OpeningResult | null>(K.opening(code), null) });
      }
      case "run":
        return NextResponse.json({ run: await lastRun(code) });
      case "issues": {
        // GST follow-up points (2B lists, filed GSTR-1 / 3B) stay on the GST tab and in the 15-day report
        const issues = (await issuesOf(code, { settings: s })).filter(onVisitList);
        const view = q.get("view") ?? "open";
        const list = view === "visit" ? visitOrder(issues) : view === "verdict" ? awaitingVerdict(issues) : view === "all" ? issues : issues.filter((i) => i.status !== "closed");
        return NextResponse.json({ issues: list, total: issues.length });
      }
      case "vouching": {
        const from = q.get("from"), to = q.get("to");
        if (from && to) return NextResponse.json({ list: await vouchingOf(code, from, to) });
        return NextResponse.json({ lists: await vouchingLists(code) });
      }
      case "cash": {
        const counts = await cashCounts(code);
        const st = await syncState(code);
        const m = await read<Masters | null>(K.masters(code), null);
        let books: { ledger: string; balance: number }[] = [];
        if (m) {
          const t = today();
          const b = await loadBooks(code, t, t);
          const tree = b ? new Tree(b.masters) : null;
          books = b && tree ? cashLedgers(b, tree).map((l) => ({ ledger: l, balance: balanceOn(b, l, t, tree) })) : [];
        }
        return NextResponse.json({ counts, books, lastPull: st.lastPull });
      }
      case "visit":
        return NextResponse.json({ visits: await visitsOf(code) });
      case "files": {
        // the files, what the checks made of each, and the register month by month from the audit start (what came
        // from the documents folder and what is still to be kept there)
        const [files, reads, m, cdocs] = await Promise.all([fileIndex(code), read<Record<string, FileRead>>(K.fileReads(code), {}), read<Masters | null>(K.masters(code), null), complianceDocs(code, s.gstin).catch(() => [])]);
        const banks = m ? (() => { const t = new Tree(m); return m.ledgers.filter((l) => t.isBank(l.name)).map((l) => l.name); })() : [];
        // a 2B / filed GSTR-1 already kept in Compliance counts as there
        const fromCompliance: FileEntry[] = cdocs.map((d) => ({ key: d.key, name: d.name, kind: (d.kind === "2b" ? "gstr2b" : "gstr1_json") as FileKind, month: d.month, size: 0, sha256: "", from: "Compliance", at: d.at }));
        const since = auditFrom(s);
        return NextResponse.json({
          files, reads, kinds: FILE_KINDS, auditFrom: since, sharedFolder: s.sharedFolder ?? null,
          register: docRegister([...files, ...fromCompliance], s, banks, since.slice(0, 7), today().slice(0, 7)),
        });
      }
      case "view": {
        const key = q.get("key") ?? "";
        const f = (await fileIndex(code)).find((x) => x.key === key);
        if (!f && !key.startsWith(`audit/${code}/photos/`)) return bad("No such file", 404);
        return NextResponse.json({ url: q.get("download") ? await downloadUrl(key, f?.name ?? "file") : await viewUrl(key) });
      }
      case "reports": {
        const to = q.get("to");
        if (to) return NextResponse.json({ report: await read<Report15 | null>(K.report(code, to), null) });
        return NextResponse.json({ reports: await reportsOf(code) });
      }
      case "handover":
        return NextResponse.json({ sheets: await handovers(code) });
      case "claude": {
        const date = q.get("date") ?? today();
        const b = await loadBooks(code, date, date);
        if (!b) return bad("No books from Tally yet");
        return NextResponse.json({ prompt: LEDGER_PROMPT, file: ledgerRequest(b.masters, s, allBalances(b, date)), fileName: `ledgers-${code}-${date}.json` });
      }
      case "gst-year": {
        const fy = q.get("fy") ?? "";
        if (!/^\d{4}-04-01$/.test(fy)) return bad("Choose the year");
        return NextResponse.json({ months: await gstr1Year(code, s, fy) });
      }
      case "ledgers-new": {
        const m = await read<Masters | null>(K.masters(code), null);
        if (!m) return NextResponse.json({ rows: [], since: null });
        const reg = (await read<LedgerRegister | null>(K.ledgerReg(code), null)) ?? (await ledgerRegister(code, m));
        const t = today();
        const b = await loadBooks(code, t, t);
        return NextResponse.json({ rows: newLedgerRows(reg, m, b ? allBalances(b, t) : undefined), since: reg.since });
      }
      case "followup": {
        const list = await followUps(code);
        return NextResponse.json({ list: list.slice(0, 30), texts: Object.fromEntries(list.slice(0, 30).map((f) => [f.id, followUpText(f, s, who.name)])), contacts: s.contacts, yesterday: yesterday() });
      }
      case "client-report": {
        const from = q.get("from") ?? "", to = q.get("to") ?? "";
        if (!ymd.safeParse(from).success || !ymd.safeParse(to).success || from > to) return bad("Choose the period");
        return NextResponse.json({ report: clientReport(await issuesOf(code, { settings: s }), s, from, to, who.name) });
      }
      default:
        return bad("Unknown request", 404);
    }
  });
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { code, section } = await ctx.params;
  return forClient(code, async (who, s) => {
    if (!writes(who.role)) return bad("Read only: you are no longer the staff on this client", 403);
    const b = await json(req);
    switch (section) {
      case "run": {
        const p = z.object({ from: ymd, to: ymd }).safeParse(b);
        if (!p.success || p.data.from > p.data.to) return bad("Choose the period");
        if (monthsBetween(p.data.from, p.data.to).length > 12) return bad("Up to 12 months at a time");
        const r = await runFor(code, s, p.data.from, p.data.to, who);
        return NextResponse.json({ ok: true, from: r.run.from, findings: r.run.findings.length, skipped: r.run.skipped, problems: r.run.problems, ...r.sync });
      }
      case "issues": {
        const p = z.object({
          ids: z.array(z.string().max(60)).min(1).max(500),
          action: z.object({ kind: z.enum(["done", "not_done", "verdict", "push", "unpush", "ask", "answer", "note", "close", "reopen"]), reason: z.string().max(1000).optional(), ok: z.boolean().optional(), note: z.string().max(1000).optional(), due: ymd.optional(), whom: z.string().max(100).optional(), text: z.string().max(2000).optional() }),
          visitId: z.string().max(60).optional(),
        }).safeParse(b);
        if (!p.success) return bad("Bad request");
        const a = p.data.action as Action;
        if (!allowed(a.kind, who)) return bad("Only the reviewer or Admin can do this", 403);
        const changed = await actOn(code, p.data.ids, a, who);
        if (a.kind === "push") await notifyPush(s, changed.map((i) => i.title), who.id, who.name, a.note, a.due);
        if (p.data.visitId && ["done", "not_done"].includes(a.kind))
          await update<Visit[]>(K.visits(code), () => [], (vs) => vs.map((v) => (v.id === p.data.visitId ? { ...v, checked: [...new Set([...v.checked, ...p.data.ids])] } : v)));
        return NextResponse.json({ ok: true, issues: changed });
      }
      case "vouching": {
        const p = z.object({ from: ymd, to: ymd }).safeParse(b);
        if (!p.success) return bad("Choose the period");
        return NextResponse.json({ list: await makeVouching(code, s, p.data.from, p.data.to) });
      }
      case "cash": {
        const p = z.object({ cashLedger: z.string().max(100), counts: z.record(z.string(), z.number().int().min(0).max(100000)), coins: z.number().min(0).max(1e6), present: z.string().min(1).max(100), note: z.string().max(500).optional(), photo: z.string().max(300).optional() }).safeParse(b);
        if (!p.success) return bad("Fill in the count and who from the client's office was present");
        const total = r2(Object.entries(p.data.counts).reduce((t, [d, n]) => t + Number(d) * n, 0) + p.data.coins);
        const t = today();
        const books = await loadBooks(code, t, t);
        const bal = books ? (p.data.cashLedger === "All" ? cashLedgers(books).reduce((x, l) => x + balanceOn(books, l, t), 0) : balanceOn(books, p.data.cashLedger, t)) : null;
        const c: CashCount = { id: newId("c"), at: new Date().toISOString(), cashLedger: p.data.cashLedger, counts: p.data.counts, coins: p.data.coins, total, books: bal === null ? null : r2(bal), difference: cashCountDifference(total, bal === null ? null : r2(bal)), present: p.data.present, by: who.name, note: p.data.note, photo: p.data.photo };
        await addCashCount(code, c);
        if (c.difference !== null && Math.abs(c.difference) > 1) {
          await update<Issue[]>(K.issues(code), () => [], (list) => [...list, manualIssue({ area: "cash", severity: "high", title: `Cash count differs from the books by Rs ${c.difference}`, detail: `Counted ${c.total} at ${c.at.slice(0, 16).replace("T", " ")} (present: ${c.present}); books ${c.books} as of the last pull. Ask the accounts team the reason.`, date: t, amount: c.difference! }, who, "visit")]);
        }
        return NextResponse.json({ ok: true, count: c });
      }
      case "visit": {
        const p = z.object({ id: z.string().max(60).optional(), finish: z.boolean().optional(), note: z.string().max(2000).optional() }).safeParse(b);
        if (!p.success) return bad("Bad request");
        if (!p.data.id) {
          const v: Visit = { id: newId("v"), date: today(), by: who.name, byId: who.id, started: new Date().toISOString(), checked: [], found: [], note: p.data.note };
          await saveVisit(code, v);
          return NextResponse.json({ visit: v });
        }
        const v = (await visitsOf(code)).find((x) => x.id === p.data.id);
        if (!v) return bad("No such visit", 404);
        const next = { ...v, note: p.data.note ?? v.note, finished: p.data.finish ? new Date().toISOString() : v.finished };
        await saveVisit(code, next);
        return NextResponse.json({ visit: next });
      }
      case "files": {
        // an upload link for a file staff choose in the browser (or a voucher / cash photo)
        const p = z.object({ name: z.string().min(1).max(200), kind: z.string().max(30), size: z.number().int().min(1).max(50 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/), type: z.string().max(100).optional() }).safeParse(b);
        if (!p.success) return bad("Bad file");
        const photo = p.data.kind === "photo";
        const kind = (FILE_KINDS.find((k) => k.id === p.data.kind)?.id ?? "other") as FileKind;
        if (!photo && (await fileIndex(code)).some((f) => f.sha256 === p.data.sha256)) return NextResponse.json({ skip: true });
        const key = photo ? `audit/${code}/photos/${p.data.sha256.slice(0, 16)}-${safeName(p.data.name)}` : `audit/${code}/files/${kind}/${p.data.sha256.slice(0, 16)}-${safeName(p.data.name)}`;
        const type = p.data.type || "application/octet-stream";
        return NextResponse.json({ skip: false, key, url: await uploadUrl(key, type, false), contentType: type });
      }
      case "reports": {
        if (who.role === "staff") return bad("Only the reviewer or Admin", 403);
        const w = lastWindow(today());
        const p = z.object({ from: ymd.optional(), to: ymd.optional(), send: z.boolean().optional() }).safeParse(b ?? {});
        const from = p.success && p.data.from ? p.data.from : w.from, to = p.success && p.data.to ? p.data.to : w.to;
        const r = await makeReport(s, from, to);
        await writeJson(K.report(code, to), r, undefined);
        const sent = p.success && p.data.send ? await sendReport(r, s, who.id) : 0;
        return NextResponse.json({ report: r, sent });
      }
      case "handover": {
        if (who.role !== "admin") return bad("Only Admin hands a client over to new staff", 403);
        const p = z.object({ toId: z.string().min(1).max(60), toName: z.string().min(1).max(100), pending: z.array(z.string().max(300)).max(30).optional() }).safeParse(b);
        if (!p.success) return bad("Choose the new staff member");
        const from = s.staff ? { id: s.staff.id, name: s.staff.name } : null;
        let sheet: HandoverSheet | null = null;
        const [cash, visits] = await Promise.all([cashCounts(code), visitsOf(code)]);
        await update<Issue[]>(K.issues(code), () => [], (issues) => {
          const r = handover(issues, from, { id: p.data.toId, name: p.data.toName }, { by: who.name, since: auditFrom(s), pending: p.data.pending ?? [], contacts: s.contacts, lastVisit: visits[0]?.date, lastCashCount: cash[0] ? { at: cash[0].at, total: cash[0].total, difference: cash[0].difference } : undefined });
          sheet = r.sheet;
          return r.issues;
        });
        await writeJson(K.handover(code, sheet!.id), sheet, undefined);
        await update<AuditSettings>(K.settings(code), () => s, (cur) => ({
          ...cur,
          staff: { id: p.data.toId, name: p.data.toName, since: today() },
          former: [...(cur.former ?? []).filter((f) => f.id !== p.data.toId), ...(from ? [{ ...from, until: sheet!.oldAccessUntil }] : [])],
        }));
        return NextResponse.json({ sheet });
      }
      case "gst": {
        const p = z.object({ action: z.enum(["refresh", "rcm-close", "mail", "remark", "marg-tally"]), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), guids: z.array(z.string().max(80)).max(5000).optional(), ids: z.array(z.string().max(200)).max(2000).optional(), to: z.array(z.string().email()).max(10).optional(), note: z.string().max(1000).optional(), which: z.enum(["gstr1", "gstr3b"]).optional(), text: z.string().max(8000).optional() }).safeParse(b);
        if (!p.success) return bad("Bad request");
        if (p.data.action === "marg-tally") {
          // one click: the newest Marg sales book against Tally as pulled now, bill by bill
          const r = await refreshMargTally(code, who);
          if (!r) return bad("This client has no Marg (Client Setup → software)");
          return NextResponse.json({ ok: true, state: margTallyFrom(r, auditFrom(s)) });
        }
        if (p.data.action === "refresh") {
          const r = await refresh2b(code);
          if (p.data.month) await syncGstPoints(code, s, p.data.month).catch(() => null);
          return NextResponse.json({ ok: true, open: r.items.filter((i) => i.status === "open").length, counts: r.counts });
        }
        if (p.data.action === "remark") {
          if (!p.data.month || !p.data.which || !p.data.text || p.data.text.trim().length < 5) return bad("Write the reason for the month's differences");
          await saveRemark(code, p.data.which, p.data.month, p.data.text, who);
          return NextResponse.json({ ok: true });
        }
        if (p.data.action === "rcm-close") {
          if (who.role === "staff") return bad("Only the reviewer or Admin", 403);
          if (!p.data.month || !p.data.guids) return bad("Choose the month");
          await closeRcm(code, p.data.month, p.data.guids);
          return NextResponse.json({ ok: true });
        }
        if (!p.data.ids?.length || !p.data.to?.length) return bad("Choose the bills and who gets the mail");
        try {
          return NextResponse.json({ ok: true, ...(await mail2b(code, s, p.data.ids, p.data.to, who, p.data.note)) });
        } catch (e) {
          return bad((e as Error).message, 409);
        }
      }
      case "opening": {
        const p = z.object({
          action: z.enum(["upload", "load", "check", "tb", "claude"]),
          what: z.enum(["audited", "tb"]).optional(),
          sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          size: z.number().int().min(1).max(200 * 1024 * 1024).optional(),
          name: z.string().min(1).max(200).optional(),
          text: z.string().min(2).max(500_000).optional(),
        }).safeParse(b);
        if (!p.success) return bad("Bad request");
        const d = p.data;
        const senior = who.role === "admin" || who.role === "reviewer";
        try {
          if (d.action === "upload") {
            if (!senior) return bad("Only the reviewer or Admin load the finalised data", 403);
            if (!d.sha256 || !d.size) return bad("Choose the file");
            const key = d.what === "tb" ? K.openingTbFile(code, d.sha256, safeName(d.name ?? "sheet.xlsx")) : K.openingUpload(code, d.sha256);
            const type = d.what === "tb" ? "application/octet-stream" : "application/gzip";
            return NextResponse.json({ key, url: await uploadUrl(key, type, false), contentType: type });
          }
          if (d.action === "load") {
            if (!senior) return bad("Only the reviewer or Admin load the finalised data", 403);
            if (!d.sha256) return bad("Choose the file");
            const info = await loadAudited(code, K.openingUpload(code, d.sha256), s, d.name ?? "export");
            const r = await runOpening(code, who.name);
            return NextResponse.json({ ok: true, ...info, counts: r.counts });
          }
          if (d.action === "check") {
            const r = await runOpening(code, who.name);
            return NextResponse.json({ ok: true, counts: r.counts });
          }
          if (d.action === "tb") {
            if (!senior) return bad("Only the reviewer or Admin load the finalised data", 403);
            if (!d.sha256 || !d.name) return bad("Choose the Excel file");
            const tb = await checkTb(code, K.openingTbFile(code, d.sha256, safeName(d.name)), d.name, who.name);
            return NextResponse.json({ ok: true, rows: tb.rows, matched: tb.matched, differ: tb.diffs.length });
          }
          if (!d.text) return bad("Paste Claude's answer");
          await saveClaudeAnswer(code, d.text, who.name);
          return NextResponse.json({ ok: true });
        } catch (e) {
          return bad((e as Error).message, 409);
        }
      }
      case "parties": {
        try {
          const r = await runParties(code, s, who);
          return NextResponse.json({ ok: true, counts: r.counts, rows: r.rows.length });
        } catch (e) {
          return bad((e as Error).message, 409);
        }
      }
      case "check": {
        // the same automatic run the agent triggers, now (new points are notified)
        return NextResponse.json({ ok: true, message: await autoCheck(code, { force: true }) });
      }
      case "import": {
        if (who.role !== "admin") return bad("Only Admin loads a Tally export", 403);
        const p = z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().min(1).max(200 * 1024 * 1024), go: z.boolean().optional() }).safeParse(b);
        if (!p.success) return bad("Choose the export file (.json.gz) made by MVCAuditAgent.exe export");
        const key = K.imports(code, p.data.sha256);
        if (!p.data.go) return NextResponse.json({ key, url: await uploadUrl(key, "application/gzip", false), contentType: "application/gzip" });
        let x: { format?: string; company?: { name?: string }; masters?: Masters; vouchers?: unknown[]; altVchId?: number; altMstId?: number };
        try { x = JSON.parse(gunzipSync(await readObject(key)).toString("utf-8")); } catch { return bad("The file is not an export of the Audit Agent"); }
        if (x.format !== "mvc-audit-export" || !x.masters || !Array.isArray(x.vouchers)) return bad("The file is not an export of the Audit Agent");
        const name = x.company?.name ?? x.masters.company?.name ?? "";
        if (name.trim().toLowerCase() !== s.tallyCompany.trim().toLowerCase()) return bad(`This export is of "${name}"; this client's Tally company is "${s.tallyCompany}" (change it in Settings if that is right)`, 409);
        const ok = x.vouchers.filter(validVoucher);
        await storeMasters(code, { ...x.masters, at: new Date().toISOString() }, "export", { altMstId: x.altMstId });
        for (let i = 0; i < ok.length; i += 3000) await storeVouchers(code, ok.slice(i, i + 3000), "export", { full: true });
        await markFullDone(code, "export", x.altVchId);
        return NextResponse.json({ ok: true, vouchers: ok.length, unreadable: x.vouchers.length - ok.length, ledgers: x.masters.ledgers.length });
      }
      case "pull": {
        // "Check now": the PCs otherwise come once an hour; they read this within 3 minutes, then pull (where Tally
        // has the company open), pick up the documents folder and the desk runs the checks
        const ask = await askPcs(code, who.name, "check").catch(() => null);
        if (!ask) return bad("Could not reach the storage to ask the PCs; try again", 503);
        return NextResponse.json({ ok: true, ask, message: "Asked. The PCs pick it up within about 3 minutes: the one with this company open in Tally pulls, the documents folder is read, and new points come to you as notifications." });
      }
      case "snapshot": {
        if (who.role === "staff") return bad("Only the reviewer or Admin", 403);
        const p = z.object({ date: ymd }).safeParse(b);
        if (!p.success) return bad("Choose the audit date");
        const snap = await saveSnapshot(code, p.data.date);
        return NextResponse.json({ ok: true, ledgers: snap.ledgers.length });
      }
      case "claude": {
        const p = z.object({ text: z.string().min(2).max(2_000_000) }).safeParse(b);
        if (!p.success) return bad("Paste or upload Claude's answer file");
        const m = await read<Masters | null>(K.masters(code), null);
        if (!m) return bad("No books from Tally yet");
        const r = ledgerAnswer(p.data.text, m);
        if (r.problem) return bad(r.problem);
        let opened = 0;
        await update<Issue[]>(K.issues(code), () => [], (issues) => {
          // Claude's points are added; earlier Claude points that are not repeated stay as they are (no auto-close)
          const fresh = r.findings.filter((f) => !issues.some((i) => i.key === f.key && i.status !== "closed"));
          const x = syncFindings(issues, fresh, { areas: [], from: "0000-00-00", to: "0000-00-00", since: auditFrom(s) }, s.staff ? { id: s.staff.id, name: s.staff.name } : null);
          opened = x.opened;
          return x.issues;
        });
        return NextResponse.json({ ok: true, opened, notes: r.notes });
      }
      case "query": {
        const p = z.object({ areas: z.array(z.string()).optional(), ids: z.array(z.string()).optional() }).safeParse(b ?? {});
        const issues = (await issuesOf(code, { settings: s })).filter(onVisitList);
        const text = queryList(issues, s, { areas: p.success ? p.data.areas : undefined, ids: p.success ? p.data.ids : undefined, by: who.name });
        const ids = p.success && p.data.ids?.length ? p.data.ids : [];
        if (ids.length) await actOn(code, ids, { kind: "ask", whom: s.contacts[0]?.name ?? "Accounts team", note: "Sent in the problem list" }, who);
        return NextResponse.json({ text });
      }
      case "export": {
        const p = z.object({ format: z.enum(["xlsx", "pdf"]), doc: DOC }).safeParse(b);
        if (!p.success) return bad("Nothing to export");
        return fileResponse(p.data.format, p.data.doc as ShareDoc);
      }
      case "share": {
        const p = z.object({ doc: DOC, to: z.array(z.string().email()).min(1).max(10), note: z.string().max(2000).optional(), greeting: z.string().max(100).optional(), what: z.string().max(100).optional() }).safeParse(b);
        if (!p.success) return bad("Choose who gets the mail (a valid email)");
        const r = await mailDoc(code, who, { doc: p.data.doc as ShareDoc, to: p.data.to, note: p.data.note, greeting: p.data.greeting, what: p.data.what });
        if (!r.sent) return bad(r.failed[0] ?? "Not sent", 502);
        return NextResponse.json({ ok: true, sent: r.sent, failed: r.failed });
      }
      case "whatsapp": {
        const p = z.object({ to: z.string().max(100), what: z.string().max(200) }).safeParse(b);
        if (!p.success) return bad("Bad request");
        await logSent(code, { at: new Date().toISOString(), by: who.name, to: [p.data.to], subject: p.data.what, ids: [], what: p.data.what, via: "whatsapp" });
        return NextResponse.json({ ok: true });
      }
      case "followup": {
        const p = z.object({ action: z.enum(["make", "read", "send"]), id: z.string().max(60).optional(), day: ymd.optional(), from: ymd.optional(), until: ymd.optional(), carry: z.boolean().optional(), via: z.enum(["email", "whatsapp"]).optional(), to: z.array(z.string().max(100)).max(10).optional() }).safeParse(b);
        if (!p.success) return bad("Bad request");
        try {
          if (p.data.action === "make") {
            const from = p.data.from ?? p.data.day ?? p.data.until ?? yesterday();
            const till = p.data.until ?? p.data.day ?? from;
            if (from > till) return bad("The first date is after the last");
            if (till > today()) return bad("Choose dates up to today");
            return NextResponse.json({ followup: await makeFollowUp(code, from, till, !!p.data.carry) });
          }
          if (!p.data.id) return bad("Which follow-up?");
          if (p.data.action === "read") return NextResponse.json({ followup: await markRead(code, p.data.id, who) });
          const whom = p.data.to ?? [];
          if (p.data.via === "email" && whom.some((t) => !z.string().email().safeParse(t).success)) return bad("Choose valid email addresses");
          return NextResponse.json({ ok: true, ...(await sendFollowUp(code, p.data.id, who, p.data.via ?? "email", whom)) });
        } catch (e) {
          return bad((e as Error).message, 409);
        }
      }
      case "client-report": {
        const p = z.object({ from: ymd, to: ymd, format: z.enum(["xlsx", "pdf"]).optional(), mail: z.object({ to: z.array(z.string().email()).min(1).max(10), note: z.string().max(2000).optional() }).optional() }).safeParse(b);
        if (!p.success || p.data.from > p.data.to) return bad("Choose the period");
        const r = clientReport(await issuesOf(code, { settings: s }), s, p.data.from, p.data.to, who.name);
        const doc = clientReportDoc(r);
        if (p.data.format) return fileResponse(p.data.format, doc);
        if (!p.data.mail) return NextResponse.json({ report: r });
        const sent = await mailDoc(code, who, {
          doc, to: p.data.mail.to, note: p.data.mail.note, what: "Internal audit report",
          greeting: s.contacts.find((c) => c.email && p.data.mail!.to.includes(c.email))?.name,
          intro: `Please find attached our internal audit report for ${s.name} for the period ${p.data.from} to ${p.data.to}: ${r.totals.found} point(s) identified, ${r.totals.corrected} corrected and ${r.totals.pending} pending as on ${p.data.to}. The summary is given below.`,
          attach: ["pdf", "xlsx"],
        });
        if (!sent.sent) return bad(sent.failed[0] ?? "Not sent", 502);
        return NextResponse.json({ ok: true, sent: sent.sent, failed: sent.failed });
      }
      default:
        return bad("Unknown request", 404);
    }
  });
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const { code, section } = await ctx.params;
  return forClient(code, async (who, s) => {
    if (!writes(who.role)) return bad("Read only", 403);
    const b = await json(req);
    switch (section) {
      case "settings": {
        if (who.role !== "admin") return bad("Only Admin changes the client settings", 403);
        if (!b || typeof b !== "object") return bad("Bad settings");
        const next = withDefaults({ ...s, ...(b as Partial<AuditSettings>), code: s.code });
        if (next.gstin && !/^\d{2}[A-Z0-9]{13}$/.test(next.gstin)) return bad("GSTIN is not valid");
        next.sharedFolder = next.sharedFolder?.trim() || undefined;
        if (next.sharedFolder && (next.sharedFolder.length > 300 || !/^(\\\\[^\\/]+[\\/][^\\/]+|[A-Za-z]:[\\/])/.test(next.sharedFolder)))
          return bad("Write the shared folder like \\\\ACCOUNTS-PC\\MVC Audit\\Advantage (or D:\\MVC Audit\\Advantage)");
        const mat = z.record(z.string(), z.number().min(0).max(1e10)).safeParse(next.materiality ?? {});
        if (!mat.success) return bad("Materiality: amounts only");
        next.materiality = mat.data;
        const rcm = z.array(z.object({ ledger: z.string().min(1).max(200), kind: z.enum(["transport", "rent", "advocate", "security", "other"]), rate: z.number().min(0).max(40) })).max(100).safeParse(next.rcmLedgers ?? []);
        if (!rcm.success) return bad("RCM ledgers: ledger, kind and rate");
        next.rcmLedgers = rcm.data;
        const pairs = z.array(z.object({ mine: z.string().min(1).max(200), theirs: z.string().min(1).max(200) })).max(100).safeParse(next.pairs ?? []);
        if (!pairs.success) return bad("Ledger pairs: this company's ledger and the other's");
        next.pairs = pairs.data;
        if (next.contacts.some((c) => c.email && !z.string().email().safeParse(c.email).success)) return bad("A contact's email is not valid");
        if (next.auditFrom && (!/^\d{4}-\d{2}-\d{2}$/.test(next.auditFrom) || isNaN(Date.parse(next.auditFrom)))) return bad("Audit from: a date");
        if (!Number.isInteger(next.margGraceDays ?? 1) || (next.margGraceDays ?? 1) < 0 || (next.margGraceDays ?? 1) > 15) return bad("Marg bill to be in Tally within: 0 to 15 days");
        await writeJson(K.settings(code), next, undefined);
        await update<{ code: string; name: string }[]>(K.clients, () => [], (list) => list.map((c) => (c.code === code ? { code, name: next.name } : c)));
        return NextResponse.json({ settings: next });
      }
      case "issues": {
        const p = z.object({ area: z.enum(AREAS.map((a) => a.id) as [Area, ...Area[]]), title: z.string().min(3).max(300), detail: z.string().max(2000).optional(), severity: z.enum(["high", "medium", "low"]).optional(), date: ymd.optional(), voucher: z.string().max(60).optional(), party: z.string().max(200).optional(), amount: z.number().optional(), visitId: z.string().max(60).optional() }).safeParse(b);
        if (!p.success) return bad("Write what the problem is");
        const i = await addIssue(code, manualIssue(p.data, who, p.data.visitId ? "visit" : "staff"));
        if (p.data.visitId) await update<Visit[]>(K.visits(code), () => [], (vs) => vs.map((v) => (v.id === p.data.visitId ? { ...v, found: [...v.found, i.id] } : v)));
        return NextResponse.json({ issue: i });
      }
      case "files": {
        const p = z.object({ key: z.string().max(400), name: z.string().max(200), kind: z.string().max(30), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), bank: z.string().max(200).optional(), size: z.number(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(b);
        if (!p.success || !p.data.key.startsWith(`audit/${code}/files/`)) return bad("Bad file");
        const e: FileEntry = { key: p.data.key, name: p.data.name, kind: (FILE_KINDS.find((k) => k.id === p.data.kind)?.id ?? "other") as FileKind, month: p.data.month ?? guessMonth(p.data.name), bank: p.data.bank || undefined, size: p.data.size, sha256: p.data.sha256, from: who.name, at: new Date().toISOString() };
        await addFile(code, e);
        if (e.kind === "marg") await onMargFile(code, e).catch(() => null); // back-dated changes since the last Marg file
        if (e.kind === "gstr2b") await refresh2b(code).catch(() => null);
        return NextResponse.json({ file: e });
      }
      case "ledgers-new": {
        const mark = z.enum(["yes", "no", "check", ""]);
        const p = z.object({ name: z.string().min(1).max(300), gst: mark.optional(), rcm: mark.optional(), tds: z.string().max(40).optional(), note: z.string().max(500).optional() }).safeParse(b);
        if (!p.success) return bad("Bad request");
        const k = normName(p.data.name);
        let ok = false;
        await update<LedgerRegister | null>(K.ledgerReg(code), () => null, (reg) => {
          if (!reg?.ledgers[k]) return reg;
          ok = true;
          const { name: _n, ...marks } = p.data;
          void _n;
          return { ...reg, ledgers: { ...reg.ledgers, [k]: { ...reg.ledgers[k], ...marks, by: who.name, at: new Date().toISOString() } } };
        });
        if (!ok) return bad("No such ledger", 404);
        return NextResponse.json({ ok: true });
      }
      default:
        return bad("Unknown request", 404);
    }
  });
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { code, section } = await ctx.params;
  return forClient(code, async (who) => {
    const b = await json(req);
    switch (section) {
      case "vouching": {
        if (!writes(who.role)) return bad("Read only", 403);
        const p = z.object({ from: ymd, to: ymd, marks: z.array(z.object({ guid: z.string().max(120), side: z.string().max(10), mark: z.enum(["ok", "problem"]).nullable(), problem: z.string().max(100).optional(), note: z.string().max(1000).optional(), photo: z.string().max(300).optional() })).min(1).max(500) }).safeParse(b);
        if (!p.success) return bad("Bad request");
        const list = await markVouch(code, p.data.from, p.data.to, p.data.marks, who);
        if (list) await vouchIssues(code, list, who);
        return NextResponse.json({ ok: true, marked: list?.lines.filter((l) => l.mark).length ?? 0, total: list?.lines.length ?? 0 });
      }
      case "files": {
        if (!writes(who.role)) return bad("Read only", 403);
        const p = z.object({ key: z.string().max(400), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), kind: z.string().max(30).optional(), bank: z.string().max(200).nullable().optional() }).safeParse(b);
        if (!p.success) return bad("Bad request");
        const list = await update<FileEntry[]>(K.files(code), () => [], (files) => files.map((f) => (f.key !== p.data.key ? f : {
          ...f, month: p.data.month ?? f.month, kind: (p.data.kind ? FILE_KINDS.find((k) => k.id === p.data.kind)?.id ?? f.kind : f.kind) as FileKind, bank: p.data.bank === null ? undefined : p.data.bank ?? f.bank,
        })));
        return NextResponse.json({ file: list.find((f) => f.key === p.data.key) });
      }
      case "handover": {
        const p = z.object({ id: z.string().max(60), note: z.string().max(2000).optional(), read: z.boolean().optional() }).safeParse(b);
        if (!p.success) return bad("Bad request");
        const k = K.handover(code, p.data.id);
        const got = await readJson<HandoverSheet>(k);
        if (!got) return bad("No such sheet", 404);
        const sh = got.data;
        if (p.data.note) sh.notes = [...sh.notes, { by: who.name, at: new Date().toISOString(), text: p.data.note }];
        if (p.data.read) sh.readBy = { name: who.name, at: new Date().toISOString() };
        await writeJson(k, sh, got.etag);
        return NextResponse.json({ sheet: sh });
      }
      default:
        return bad("Unknown request", 404);
    }
  });
}
