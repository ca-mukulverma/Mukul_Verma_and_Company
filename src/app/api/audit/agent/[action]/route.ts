import { gunzipSync } from "zlib";
import { NextRequest, NextResponse } from "next/server";
import { deskFromRequest } from "@/lib/desk";
import { r2Configured, uploadUrl } from "@/lib/r2";
import { redis } from "@/lib/redis";
import { heartbeat, LOCK_SECONDS, PC_RE, releaseLock, takeLock } from "@/lib/audit/agent";
import { FILE_KINDS, kindOfFolder } from "@/lib/audit/report";
import { addFile, fileIndex, K, markFullDone, read, settingsOf, storeMasters, storeSweep, storeVouchers, syncState } from "@/lib/audit/server";
import { validVoucher } from "@/lib/audit/sync";
import { Tree, normName } from "@/lib/audit/books";
import { guessMonth, safeName } from "@/lib/audit/files";
import type { Masters } from "@/lib/audit/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The Windows Audit Agent (audit-agent/, docs/AUDIT_DESK.md) talks only to these routes, with its client's key
// ("Authorization: Bearer mvcd_..." from Control Centre; app Audit Agent). One key = one client company.
//
//   GET  hello      what to read: the Tally company name, drop-folder sub-folders, bank ledgers, pull times
//   POST heartbeat  this PC: Tally open?, companies loaded, data folder; answer: pull needed? pull now asked?
//   POST lock       the pull lock (one PC at a time); {release: true} gives it back
//   POST masters    groups and ledgers (gzipped JSON)
//   POST vouchers   changed vouchers (gzipped JSON); {done: true} after the last month of the first full pull
//   POST sweep      all voucher GUIDs of a month, so deleted vouchers go here too
//   POST file       a file in the drop folder: an upload link (or skip when the same file is already in)
//   POST file-done  the file is uploaded: put it in the client's file list

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const MAX = 8 * 1024 * 1024; // after unzipping

async function body(req: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    let buf: Buffer = Buffer.from(await req.arrayBuffer());
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf, { maxOutputLength: MAX });
    if (buf.length > MAX) return null;
    return JSON.parse(buf.toString("utf-8"));
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  return handle(request, (await params).action);
}
export async function POST(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  return handle(request, (await params).action);
}

async function handle(request: NextRequest, action: string) {
  const who = await deskFromRequest(request);
  if (!who) return bad("Key not accepted", 401);
  if (who.app !== "AUDIT_DESK") return bad("This key is not for the Audit Agent", 403);
  if (!r2Configured()) return bad("Storage is not set up on the website", 503);
  const code = who.code;
  const s = await settingsOf(code);
  if (!s) return bad(`${who.name} is not set up on the Audit Desk yet (Admin: Audit Desk → Set up)`, 409);

  if (action === "hello") {
    const m = await read<Masters | null>(K.masters(code), null);
    const banks = m ? (() => { const t = new Tree(m); return m.ledgers.filter((l) => t.isBank(l.name)).map((l) => l.name); })() : [];
    const st = await syncState(code);
    return NextResponse.json({
      code, name: s.name, tallyCompany: s.tallyCompany,
      folders: FILE_KINDS.map((k) => k.folder),
      bankFolders: banks.map(safeName),
      pullTimes: ["13:30", "18:30"], heartbeatMinutes: 5, lockSeconds: LOCK_SECONDS,
      lastAlterId: st.lastAlterId, fullDone: st.fullDone, booksFrom: m?.company.booksFrom ?? null,
      serverTime: new Date().toISOString(),
    });
  }

  const b = await body(request);
  if (!b) return bad("Bad or too large request");
  const pc = String(b.pc ?? "");
  if (!PC_RE.test(pc)) return bad("Bad PC name");

  if (action === "heartbeat") {
    const companies = Array.isArray(b.companies) ? b.companies.map(String).slice(0, 50) : [];
    await heartbeat(code, {
      pc, version: String(b.version ?? "").slice(0, 20), tally: !!b.tally, port: Number(b.port) || undefined, companies,
      dataPath: b.dataPath ? String(b.dataPath).slice(0, 300) : undefined, queue: Number(b.queue) || 0, error: b.error ? String(b.error).slice(0, 300) : undefined,
    });
    const st = await syncState(code);
    let pullNow = false;
    try {
      pullNow = (await redis.get(`audit:pullnow:${code}`)) === "1";
    } catch { /* optional */ }
    const open = companies.some((c) => normName(c) === normName(s.tallyCompany));
    const changed = b.altVchId !== undefined && Number(b.altVchId) !== st.altVchId;
    const mChanged = b.altMstId !== undefined && Number(b.altMstId) !== st.altMstId;
    return NextResponse.json({ companyOpen: open, pull: open && (pullNow || !st.fullDone || changed || mChanged), pullNow, mastersChanged: mChanged, lastAlterId: st.lastAlterId, fullDone: st.fullDone });
  }

  if (action === "lock") {
    if (b.release) {
      await releaseLock(code, pc);
      try { await redis.del(`audit:pullnow:${code}`); } catch { /* optional */ }
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json(await takeLock(code, pc));
  }

  if (action === "masters") {
    const m = b.masters as Masters | undefined;
    if (!m || !Array.isArray(m.groups) || !Array.isArray(m.ledgers) || !m.company) return bad("Bad masters");
    if (normName(m.company.name ?? "") !== normName(s.tallyCompany)) return bad(`This is "${m.company.name}"; the key is for "${s.tallyCompany}"`, 409);
    await storeMasters(code, { ...m, at: new Date().toISOString() }, pc, { altMstId: Number(b.altMstId) || undefined });
    return NextResponse.json({ ok: true, ledgers: m.ledgers.length });
  }

  if (action === "vouchers") {
    const company = String(b.company ?? "");
    if (company && normName(company) !== normName(s.tallyCompany)) return bad(`This is "${company}"; the key is for "${s.tallyCompany}"`, 409);
    const list = Array.isArray(b.vouchers) ? b.vouchers : [];
    const ok = list.filter(validVoucher);
    if (ok.length !== list.length) return bad(`${list.length - ok.length} voucher(s) not readable`);
    const r = ok.length ? await storeVouchers(code, ok, pc, { full: !!b.full, altVchId: b.done || !b.full ? Number(b.altVchId) || undefined : undefined }) : { months: [], stored: 0 };
    if (b.done) await markFullDone(code, pc, Number(b.altVchId) || undefined);
    return NextResponse.json({ ok: true, ...r });
  }

  if (action === "sweep") {
    const month = String(b.month ?? "");
    if (!/^\d{4}-\d{2}$/.test(month) || !Array.isArray(b.guids)) return bad("Bad sweep");
    return NextResponse.json({ ok: true, ...(await storeSweep(code, month, b.guids.map(String), pc)) });
  }

  if (action === "file" || action === "file-done") {
    const name = String(b.name ?? "").slice(0, 200);
    const folder = String(b.folder ?? "").slice(0, 300);
    const sha256 = String(b.sha256 ?? "");
    const size = Number(b.size) || 0;
    if (!name || !/^[a-f0-9]{64}$/.test(sha256) || size <= 0 || size > 50 * 1024 * 1024) return bad("Bad file");
    const kind = kindOfFolder(folder);
    const key = `audit/${code}/files/${kind}/${sha256.slice(0, 16)}-${safeName(name)}`;
    if (action === "file") {
      if ((await fileIndex(code)).some((f) => f.sha256 === sha256)) return NextResponse.json({ skip: true });
      const type = /\.json$/i.test(name) ? "application/json" : "application/octet-stream";
      return NextResponse.json({ skip: false, key, url: await uploadUrl(key, type, false), contentType: type });
    }
    // bank statements: the sub-folder under "Bank Statements" is the Tally bank ledger
    let bank: string | undefined;
    if (kind === "bank") {
      const sub = folder.replace(/\\/g, "/").split("/").filter(Boolean)[1] ?? "";
      const m = await read<Masters | null>(K.masters(code), null);
      bank = m?.ledgers.find((l) => safeName(l.name) === sub || normName(l.name) === normName(sub))?.name;
    }
    await addFile(code, { key, name, kind, month: guessMonth(name, String(b.modified ?? "")), bank, size, sha256, from: `agent:${pc}`, at: new Date().toISOString() });
    return NextResponse.json({ ok: true });
  }

  return bad("Unknown request", 404);
}
