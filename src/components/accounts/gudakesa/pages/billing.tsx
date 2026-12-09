"use client";

// Billing (gk/ui/billing_pages.py BillingPage, OrderDialog, DaysDialog, TdsChoice; gk/ui/po_pages.py)
import React, { useEffect, useRef, useState } from "react";
import {
  Area,
  Btn,
  Check,
  Combo,
  DateIn,
  Form,
  H2,
  Modal,
  Muted,
  Num,
  Page,
  Row,
  Select,
  Stretch,
  Table,
  Tabs,
  Text,
  copyText,
  inr,
  pickFiles,
  upload,
  useDesk,
  useSelection,
  openFile,
  type Col,
  type Row_,
} from "../ui";

export const STATUS_COLORS: Record<string, string> = { DRAFT: "#FFF8E1", READY: "#E3F2FD", BILLED: "#E8F5E9", HOLD: "#FCE4EC" };
const STATE_COLORS: Record<string, string> = { OVERDUE: "#FDECEA", "OVER-BILLED": "#FDECEA", "DUE SOON": "#FFF8E1", COMPLETE: "#EAF6EE", OPEN: "#FFFFFF" };
const PO_ACCEPT = ".pdf,.png,.jpg,.jpeg";
const FILTERS = ["Open (draft + ready + hold)", "Ready", "Draft", "Billed", "All"];

interface Lists {
  orders: Row_[];
  days: Row_[];
  po_usage: Row_[];
  pos: Row_[];
}
interface FormData_ {
  customers: string[];
  ledgers: string[];
  default_ledger: string;
  post_tds: boolean;
  resources: string[];
  last_month: string;
}

// ─── reading POs (shared with Home) ─────────────────────────────────────────
export async function readPoFiles(desk: ReturnType<typeof useDesk>, files?: File[]) {
  const { engine, run, info } = desk;
  const chosen = (files ?? (await pickFiles(PO_ACCEPT, true))).filter((f) => /\.(pdf|png|jpe?g)$/i.test(f.name));
  if (!chosen.length) return false;
  const text = await run("Reading PO …", async () => {
    const paths: string[] = [];
    for (const f of chosen) paths.push(await upload(engine, "evidence", f));
    return engine.call<string>("webui.read_po_files", [paths]);
  });
  if (text !== undefined) await info("PO read", text);
  return text !== undefined;
}

export function ClaudePODialog({ close, file }: { close: (v: boolean | null) => void; file?: File }) {
  const desk = useDesk();
  const { engine, run, info } = desk;
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [instr, setInstr] = useState("");
  const [url, setUrl] = useState("https://claude.ai/new");
  const [ans, setAns] = useState("");

  async function set(f: File) {
    const r = await run("Keeping a copy of the PO …", async () => {
      const p = await upload(engine, "evidence", f);
      return engine.call<{ file: string; instructions: string; url: string }>("services.claude_po_start", [p]);
    });
    if (!r) return;
    setPath(r.file);
    setName(f.name);
    setInstr(r.instructions);
    setUrl(r.url);
  }
  useEffect(() => {
    if (file) set(file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function pick() {
    const [f] = await pickFiles(PO_ACCEPT);
    if (f) await set(f);
  }
  async function copyOnly() {
    const t = instr || (await engine.call<string>("webui.claude_instructions"));
    await copyText(t);
    await info("Copied", "The instructions are on the clipboard - paste them in Claude chat with Ctrl+V.");
  }
  async function openClaude() {
    await copyText(instr).catch(() => undefined);
    window.open(url, "_blank");
  }
  async function load() {
    const [f] = await pickFiles(".json,.txt");
    if (f) setAns(await f.text());
  }
  async function make() {
    const text = ans.trim();
    if (!text) return info("Claude's answer", "Paste Claude's answer in the box first (Step 3).");
    const res = await run("Checking Claude's answer …", () => engine.call<string>("webui.claude_po_import", [text, path]));
    if (res === undefined) return;
    close(true);
    await info("PO read", res);
  }
  return (
    <Modal
      title="Read PO with Claude (free - no API)"
      width={860}
      foot={[<Btn key="l" text="Load Claude's file…" onClick={load} />, <Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="m" text="Make draft order" kind="primary" onClick={make} />]}
    >
      <Muted>Claude reads the whole PO - every page, payment terms, instalments, ship-to - and gives the details back. Nothing is posted: you get a DRAFT order to check, as always.</Muted>
      <H2>Step 1 - choose the PO</H2>
      <Row>
        <Btn text="Choose PO file…" kind="primary" onClick={pick} />
        <Muted>{name ? `✔ ${name}` : "No PO chosen yet"}</Muted>
      </Row>
      <H2>Step 2 - let Claude read it</H2>
      <div>Click the button: the instructions are copied and Claude chat opens in a new tab. In Claude: drag the same PO file from your computer into the chat box, press Ctrl+V (paste the instructions) and Enter. Wait for Claude&apos;s answer.</div>
      <Row>
        <Btn text="Copy instructions & open Claude" kind="good" onClick={openClaude} disabled={!path} />
        <Btn text="Copy instructions only" onClick={copyOnly} />
      </Row>
      <H2>Step 3 - bring Claude&apos;s answer back</H2>
      <div>Under Claude&apos;s answer click &apos;Copy&apos;, then click in the box below and press Ctrl+V. (Or save Claude&apos;s answer as a .json file and load it.)</div>
      <Area value={ans} onChange={setAns} rows={12} placeholder="Paste Claude's answer here (Ctrl+V)" />
    </Modal>
  );
}

// ─── TDS choice (orders + resource days) ────────────────────────────────────
const PRESETS = ["As per customer", "No TDS", "1%", "2%", "10%", "Other %"];

function initialKind(p: unknown) {
  if (p === null || p === undefined || p === "") return "As per customer";
  const n = Number(p);
  if (n === 0) return "No TDS";
  return PRESETS.includes(`${+n}%`) ? `${+n}%` : "Other %";
}

function useTds(rec: Row_, postTds: boolean) {
  const [kind, setKind] = useState(initialKind(rec.tds_pct));
  const [pct, setPct] = useState(Number(rec.tds_pct ?? 0) || 0);
  const [entry, setEntry] = useState(rec.tds_entry === null || rec.tds_entry === undefined || rec.tds_entry === "" ? postTds : !!Number(rec.tds_entry));
  const [custPct, setCustPct] = useState<number | null>(null);
  useEffect(() => {
    if (kind.startsWith("As per customer")) setPct(Number(custPct ?? 0));
    else if (kind === "No TDS") setPct(0);
    else if (kind.endsWith("%") && kind !== "Other %") setPct(Number(kind.slice(0, -1)));
  }, [kind, custPct]);
  const values = { tds_pct: kind.startsWith("As per customer") ? null : pct, tds_entry: entry ? 1 : 0 };
  return { kind, setKind, pct, setPct, entry, setEntry, custPct, setCustPct, values };
}

function TdsChoice({ t, amount }: { t: ReturnType<typeof useTds>; amount: string }) {
  const label = (k: string) => (k === "As per customer" ? "As per customer" + (t.custPct !== null && t.custPct !== undefined ? ` (${+t.custPct}%)` : " (not set)") : k);
  return (
    <div className="gk-card" style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: "8px 12px", flexWrap: "wrap" }}>
      <H2 style={{ margin: 0 }}>TDS the customer will deduct (not printed on the bill):</H2>
      <Select value={t.kind} onChange={t.setKind} options={PRESETS} labels={Object.fromEntries(PRESETS.map((k) => [k, label(k)]))} width={190} />
      <span style={{ opacity: t.kind === "Other %" ? 1 : 0.6 }}>
        <Num value={t.pct} onChange={(v) => t.kind === "Other %" && t.setPct(v)} width={90} min={0} max={30} /> %
      </span>
      <Check
        checked={t.entry}
        onChange={t.setEntry}
        label="Make the TDS entry in Tally"
        tip={"Ticked: a journal Dr TDS Receivable / Cr customer is posted with the bill.\nNot ticked: no TDS entry - the bill is posted alone."}
      />
      <Muted>{amount}</Muted>
    </div>
  );
}

// ─── order dialog ───────────────────────────────────────────────────────────
interface Line {
  ledger: string;
  amount: number;
  description: string;
}

function OrderDialog({ order, form, close }: { order: Row_ | null; form: FormData_; close: (v: boolean | null) => void }) {
  const { engine, run, info, ask } = useDesk();
  const o0 = order ?? { status: "DRAFT", source: "PO", terms_delivery: "Immediate", lines_json: "[]" };
  const s = (k: string) => (o0[k] === null || o0[k] === undefined ? "" : String(o0[k]));
  const [f, setF] = useState<Record<string, string>>({
    customer: s("customer"),
    source: s("source") || "PO",
    po_no: s("po_no"),
    terms_delivery: s("terms_delivery") || "Immediate",
    ref: s("ref"),
    evidence: s("evidence"),
    consignee_name: s("consignee_name"),
    consignee_address: s("consignee_address"),
    consignee_state: s("consignee_state"),
    narration: s("narration"),
    remarks: s("remarks"),
    cdays: s("credit_days"),
    pay_terms: s("pay_terms"),
  });
  const [poDate, setPoDate] = useState<string | null>((o0.po_date as string) || null);
  const [billDate, setBillDate] = useState<string | null>((o0.bill_date as string) || null);
  const parsed: Line[] = JSON.parse(String(o0.lines_json || "[]") || "[]");
  const [lines, setLines] = useState<Line[]>((parsed.length ? parsed : [{}]).map((l: Partial<Line>) => ({ ledger: l.ledger || form.default_ledger, amount: Number(l.amount || 0), description: l.description || "" })));
  const [cur, setCur] = useState(0);
  const tds = useTds(o0, form.post_tds);
  const [calc, setCalc] = useState({ calc: "", tds: "" });
  const set = (k: string) => (v: string) => setF((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    engine.call<number | null>("webui.customer_tds", [f.customer]).then((p) => tds.setCustPct(p ?? null), () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.customer]);

  function collect(): Row_ {
    const ls = lines.filter((l) => l.amount || l.description.trim());
    return {
      ...o0,
      customer: f.customer,
      source: f.source,
      po_no: f.po_no.trim(),
      po_date: poDate,
      bill_date: billDate,
      terms_delivery: f.terms_delivery.trim(),
      ref: f.ref.trim(),
      evidence: f.evidence.trim(),
      consignee_name: f.consignee_name.trim(),
      consignee_address: f.consignee_address.trim(),
      consignee_state: f.consignee_state.trim(),
      narration: f.narration.trim(),
      remarks: f.remarks.trim(),
      credit_days: /^\d+$/.test(f.cdays.trim()) ? Number(f.cdays.trim()) : null,
      pay_terms: f.pay_terms.trim() || null,
      ...tds.values,
      lines_json: JSON.stringify(ls),
    };
  }
  const key = JSON.stringify(collect());
  useEffect(() => {
    const t = setTimeout(() => engine.call<{ calc: string; tds: string }>("webui.order_calc", [JSON.parse(key)]).then(setCalc, () => undefined), 250);
    return () => clearTimeout(t);
  }, [key, engine]);

  async function attach() {
    const [file] = await pickFiles(PO_ACCEPT);
    if (!file) return;
    const p = await run("Attaching …", () => upload(engine, "evidence", file));
    if (p) set("evidence")(p);
  }
  async function preview() {
    const p = await run("Making the draft PDF …", () => engine.call<string>("webui.order_preview", [collect()]));
    if (p) await openFile(engine, p);
  }
  async function save(status: string) {
    const o = collect();
    const chk = await run("Checking …", () => engine.call<{ hard: string[]; warnings: string[] }>("webui.order_check", [o, status]));
    if (!chk) return;
    if (chk.hard.length) return info("Please fix first", chk.hard.map((e) => "• " + e).join("\n"));
    if (chk.warnings.length && !(await ask("Check", chk.warnings.map((w) => "• " + w).join("\n") + "\n\nSave anyway?"))) return;
    const id = await run("Saving …", () => engine.call<number>("webui.order_save", [o, status]));
    if (id) close(true);
  }
  const upd = (i: number, k: keyof Line, v: string | number) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));

  return (
    <Modal
      title={"Licence / one-off order" + (o0.id ? `  #${o0.id}` : "")}
      width={1080}
      height="92vh"
      foot={[
        <Btn key="p" text="Preview invoice" onClick={preview} />,
        <Stretch key="s" />,
        <Btn key="c" text="Cancel" onClick={() => close(null)} />,
        <Btn key="d" text="Save as draft" onClick={() => save("DRAFT")} />,
        <Btn key="r" text="Save - ready to bill" kind="primary" onClick={() => save("READY")} />,
      ]}
    >
      <div className="gk-row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
        <div style={{ flex: 1 }}>
          <Form
            rows={[
              ["Customer *", <Combo key="c" value={f.customer} onChange={set("customer")} items={form.customers} width="100%" />],
              ["Order came by", <Select key="s" value={f.source} onChange={set("source")} options={["PO", "WHATSAPP", "EMAIL"]} />],
              ["PO / WhatsApp ref *", <Text key="p" value={f.po_no} onChange={set("po_no")} placeholder="PO number, or 'WhatsApp 16-11-2026 Mr X'" width="100%" />],
              ["PO date", <DateIn key="d" value={poDate} onChange={setPoDate} blank />],
            ]}
          />
        </div>
        <div style={{ flex: 1 }}>
          <Form
            rows={[
              ["Bill date (blank = posting day)", <DateIn key="b" value={billDate} onChange={setBillDate} blank />],
              ["Terms of delivery", <Text key="t" value={f.terms_delivery} onChange={set("terms_delivery")} width="100%" />],
              [
                "Payment terms",
                <React.Fragment key="pt">
                  <Text value={f.cdays} onChange={set("cdays")} placeholder="days (blank = customer's)" width={150} />
                  <Text value={f.pay_terms} onChange={set("pay_terms")} placeholder="PO's words, e.g. Net 45 days (blank = '<days> Days from the date of Invoice')" style={{ flex: 1 }} />
                </React.Fragment>,
              ],
              ["Our reference", <Text key="r" value={f.ref} onChange={set("ref")} placeholder="your own reference, e.g. 74182-1" width="100%" />],
              [
                "PO / screenshot file",
                <React.Fragment key="e">
                  <Text value={f.evidence} onChange={set("evidence")} placeholder="PO PDF / WhatsApp screenshot" style={{ flex: 1 }} />
                  <Btn text="Attach…" onClick={attach} />
                  {f.evidence && <Btn text="Open" onClick={() => openFile(engine, f.evidence)} />}
                </React.Fragment>,
              ],
            ]}
          />
        </div>
      </div>
      <H2>Consignee (ship to)</H2>
      <Row style={{ flexWrap: "nowrap" }}>
        <Text value={f.consignee_name} onChange={set("consignee_name")} placeholder="Ship-to name (end customer) - leave blank if same as buyer" style={{ flex: 2 }} />
        <Text value={f.consignee_address} onChange={set("consignee_address")} placeholder="Ship-to address, lines separated by |" style={{ flex: 3 }} />
        <Text value={f.consignee_state} onChange={set("consignee_state")} placeholder="State" style={{ flex: 1 }} />
      </Row>
      <H2>Items  (description: one line per row - product, users, entitlement, site, billing period)</H2>
      <div className="gk-tablewrap" style={{ maxHeight: 360 }}>
        <table className="gk-table">
          <thead>
            <tr>
              <th style={{ width: 210 }}>Sales ledger</th>
              <th style={{ width: 180 }}>Amount ₹ (minus = credit)</th>
              <th>Description</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className={cur === i ? "sel" : ""} onClick={() => setCur(i)}>
                <td style={{ verticalAlign: "top" }}>
                  <Combo value={l.ledger} onChange={(v) => upd(i, "ledger", v)} items={form.ledgers} width={200} />
                </td>
                <td style={{ verticalAlign: "top" }}>
                  <Num value={l.amount} onChange={(v) => upd(i, "amount", v)} width={170} min={-1e10} max={1e10} />
                </td>
                <td>
                  <Area
                    value={l.description}
                    onChange={(v) => upd(i, "description", v)}
                    rows={Math.min(14, Math.max(4, l.description.split("\n").length + 1))}
                    placeholder={"Jira Cloud Standard\nUp to 50 users\nEntitlement: E-XXX-XXX-XXX-XXX\nSite: xyz.atlassian.net\nBilling period: Nov 1, 2026 - Nov 1, 2027"}
                    style={{ width: "100%" }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Row>
        <Btn text="+ Add line" onClick={() => setLines((ls) => [...ls, { ledger: form.default_ledger, amount: 0, description: "" }])} />
        <Btn
          text="Remove line"
          kind="danger"
          onClick={() => {
            setLines((ls) => ls.filter((_, j) => j !== cur));
            setCur(0);
          }}
        />
        <Stretch />
        <span style={{ fontSize: "10.5pt", fontWeight: 600 }}>{calc.calc}</span>
      </Row>
      <TdsChoice t={tds} amount={calc.tds} />
      <Row style={{ flexWrap: "nowrap" }}>
        <Text value={f.narration} onChange={set("narration")} placeholder="Narration (blank = 'Attn: <customer contact>')" style={{ flex: 1 }} />
        <Text value={f.remarks} onChange={set("remarks")} placeholder="Internal remarks (not printed)" style={{ flex: 1 }} />
      </Row>
    </Modal>
  );
}

// ─── resource days dialog ───────────────────────────────────────────────────
function DaysDialog({ rec, form, close }: { rec: Row_ | null; form: FormData_; close: (v: boolean | null) => void }) {
  const { engine, run, info, ask } = useDesk();
  const d0 = rec ?? { month: form.last_month, status: "DRAFT", ot_days: 0 };
  const [res, setRes] = useState(String(d0.resource ?? form.resources[0] ?? ""));
  const [month, setMonth] = useState(String(d0.month ?? form.last_month));
  const [days, setDays] = useState(Number(d0.days ?? 0));
  const [ot, setOt] = useState(Number(d0.ot_days ?? 0));
  const [pf, setPf] = useState<string | null>((d0.period_from as string) || null);
  const [pt, setPt] = useState<string | null>((d0.period_to as string) || null);
  const [told, setTold] = useState(String(d0.told_by ?? ""));
  const [bd, setBd] = useState<string | null>((d0.bill_date as string) || null);
  const tds = useTds(d0, form.post_tds);
  const [calc, setCalc] = useState({ calc: "", tds: "" });

  useEffect(() => {
    engine
      .call<string>("webui.resource_customer", [res])
      .then((c) => engine.call<number | null>("webui.customer_tds", [c]))
      .then((p) => tds.setCustPct(p ?? null), () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res]);

  const collect = (): Row_ => ({ ...d0, resource: res, month, days, ot_days: ot, period_from: pf, period_to: pt, told_by: told.trim(), bill_date: bd, ...tds.values });
  const key = JSON.stringify(collect());
  useEffect(() => {
    const t = setTimeout(() => engine.call<{ calc: string; tds: string }>("webui.days_calc", [JSON.parse(key)]).then(setCalc, () => undefined), 250);
    return () => clearTimeout(t);
  }, [key, engine]);

  async function full() {
    const n = await engine.call<number | null>("webui.full_month", [month]);
    if (n) setDays(n);
  }
  async function save(status: string) {
    const d = collect();
    const chk = await run("Checking …", () => engine.call<{ hard: string[]; dup: boolean }>("webui.days_check", [d, status]));
    if (!chk) return;
    if (chk.hard.length) return info("Please fix first", chk.hard.map((e) => "• " + e).join("\n"));
    if (chk.dup && !(await ask("Already entered", `${res} ${month} is already entered. Add again (e.g. a second bill for the same month)?`))) return;
    const id = await run("Saving …", () => engine.call<number>("webui.days_save", [d, status]));
    if (id) close(true);
  }
  return (
    <Modal
      title="Resource days for a month"
      width={680}
      foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="d" text="Save as draft" onClick={() => save("DRAFT")} />, <Btn key="r" text="Save - ready to bill" kind="primary" onClick={() => save("READY")} />]}
    >
      <Form
        rows={[
          ["Resource", <Select key="r" value={res} onChange={setRes} options={form.resources} width={260} />],
          ["Month (YYYY-MM)", <Text key="m" value={month} onChange={(v) => setMonth(v.replace(/[^\d-]/g, "").slice(0, 7))} width={110} />],
          [
            "Days worked",
            <React.Fragment key="d">
              <Num value={days} onChange={setDays} width={110} step={0.5} min={0} max={31} />
              <Btn text="Full month" onClick={full} />
            </React.Fragment>,
          ],
          ["Overtime days", <Num key="o" value={ot} onChange={setOt} width={110} step={0.5} min={0} max={31} />],
          ["Period from (if joined mid-month)", <DateIn key="pf" value={pf} onChange={setPf} blank />],
          ["Period to (if left mid-month)", <DateIn key="pt" value={pt} onChange={setPt} blank />],
          ["Days told by", <Text key="t" value={told} onChange={setTold} placeholder="e.g. Deepak (Microgenesis) on WhatsApp 02-11-2026" width="100%" />],
          ["Bill date (blank = posting day)", <DateIn key="b" value={bd} onChange={setBd} blank />],
        ]}
      />
      <TdsChoice t={tds} amount={calc.tds} />
      <H2 style={{ whiteSpace: "pre-wrap" }}>{calc.calc}</H2>
    </Modal>
  );
}

// ─── PO register (POs billed in parts) ──────────────────────────────────────
function PODialog({ po, form, close }: { po: Row_ | null; form: FormData_; close: (v: boolean | null) => void }) {
  const { engine, info } = useDesk();
  const p0 = po ?? { kind: "INSTALMENTS", frequency: "Monthly" };
  const [kinds, setKinds] = useState<{ kinds: Record<string, string>; freq: string[] }>({ kinds: {}, freq: ["Monthly"] });
  const [cust, setCust] = useState(String(p0.customer ?? ""));
  const [poNo, setPoNo] = useState(String(p0.po_no ?? ""));
  const [poDate, setPoDate] = useState<string | null>((p0.po_date as string) || null);
  const [kind, setKind] = useState(String(p0.kind ?? "INSTALMENTS"));
  const [value, setValue] = useState(Number(p0.value ?? 0));
  const [n, setN] = useState(Number(p0.bills_planned ?? 12) || 12);
  const [freq, setFreq] = useState(String(p0.frequency || "Monthly"));
  const [first, setFirst] = useState<string | null>((p0.first_bill as string) || null);
  const [to, setTo] = useState<string | null>((p0.period_to as string) || null);
  const [ledger, setLedger] = useState(String(p0.ledger || form.default_ledger));
  const [desc, setDesc] = useState(String(p0.description ?? ""));
  const [notes, setNotes] = useState(String(p0.notes ?? ""));
  const [sched, setSched] = useState<string[][]>(
    ((p0.schedule as { due: string; amount: number; note: string }[]) ?? []).map((s) => {
      const d = String(s.due ?? "").slice(0, 10);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
      return [m ? `${m[3]}-${m[2]}-${m[1]}` : d, s.amount ? Number(s.amount).toFixed(2) : "", s.note ?? ""];
    })
  );
  const [cur, setCur] = useState(0);
  const [preview, setPreview] = useState("");
  useEffect(() => {
    engine.call<typeof kinds>("webui.po_kinds").then(setKinds, () => undefined);
  }, [engine]);
  useEffect(() => {
    engine.call<string>("webui.po_preview", [kind, value, n, first, poDate, freq]).then(setPreview, () => setPreview(""));
  }, [engine, kind, value, n, first, poDate, freq]);
  async function save() {
    try {
      await engine.call("webui.po_save", [
        { id: p0.id, customer: cust, po_no: poNo, po_date: poDate, kind, value, bills_planned: n, frequency: freq, first_bill: first, period_to: to, ledger, description: desc, notes },
        sched,
      ]);
      close(true);
    } catch (e) {
      await info("Check", String((e as Error).message ?? e));
    }
  }
  const inst = kind === "INSTALMENTS";
  return (
    <Modal title="PO billed in parts" width={780} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="v" text="Save PO" kind="primary" onClick={save} />]}>
      <Form
        rows={[
          ["Customer *", <Combo key="c" value={cust} onChange={setCust} items={form.customers} width="100%" />],
          ["PO number *", <Text key="p" value={poNo} onChange={setPoNo} width="100%" />],
          ["PO date", <DateIn key="d" value={poDate} onChange={setPoDate} blank />],
          ["How it is billed", <Select key="k" value={kind} onChange={setKind} options={Object.keys(kinds.kinds).length ? Object.keys(kinds.kinds) : [kind]} labels={kinds.kinds} width={300} />],
          ["PO value before GST", <Num key="v" value={value} onChange={setValue} width={180} />],
          ["Number of bills", <span key="n" style={{ opacity: inst ? 1 : 0.5 }}><Num value={n} onChange={(v) => inst && setN(Math.round(v))} width={100} step={1} min={0} max={120} /></span>],
          ["Every", <span key="f" style={{ opacity: inst ? 1 : 0.5 }}><Select value={freq} onChange={(v) => inst && setFreq(v)} options={kinds.freq} width={160} /></span>],
          ["First bill date", <DateIn key="fb" value={first} onChange={setFirst} blank />],
          ["PO ends on", <DateIn key="to" value={to} onChange={setTo} blank />],
          ["Sales ledger", <Combo key="l" value={ledger} onChange={setLedger} items={form.ledgers} width="100%" />],
          ["Description", <Area key="ds" value={desc} onChange={setDesc} rows={3} placeholder="Description printed on every bill of this PO (product, users, site …)" style={{ width: "100%" }} />],
          ["Notes", <Text key="no" value={notes} onChange={setNotes} width="100%" />],
        ]}
      />
      {kind === "SCHEDULE" && (
        <>
          <H2>Fixed schedule: one row per bill (date, amount before GST, note)</H2>
          <div className="gk-tablewrap" style={{ maxHeight: 220 }}>
            <table className="gk-table">
              <thead>
                <tr>
                  <th>Bill date (DD-MM-YYYY)</th>
                  <th>Amount before GST</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {sched.map((r, i) => (
                  <tr key={i} className={cur === i ? "sel" : ""} onClick={() => setCur(i)}>
                    {r.map((c, j) => (
                      <td key={j}>
                        <Text value={c} onChange={(v) => setSched((s) => s.map((x, k) => (k === i ? x.map((y, m) => (m === j ? v : y)) : x)))} width="100%" />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Row>
            <Btn text="+ Add date" onClick={() => setSched((s) => [...s, ["", "", ""]])} />
            <Btn text="Remove date" kind="danger" onClick={() => setSched((s) => s.filter((_, k) => k !== cur))} />
          </Row>
        </>
      )}
      <Muted>{preview}</Muted>
    </Modal>
  );
}

const PO_COLS: Col[] = [
  ["state", "Status", 95, "text"],
  ["customer", "Customer", 200, "text"],
  ["po_no", "PO", 150, "text"],
  ["kind_text", "How billed", 130, "text"],
  ["value", "PO value", 110, "money"],
  ["billed", "Billed", 110, "money"],
  ["value_left", "Left", 110, "money"],
  ["done_txt", "Bills made / planned", 130, "text"],
  ["next_due", "Next bill due", 100, "date"],
  ["next_amount", "Next amount", 110, "money"],
  ["notes", "Notes", 200, "text"],
];

function POTab({ rows, form, reload, openOrder }: { rows: Row_[]; form: FormData_; reload: () => void; openOrder: (id: number) => void }) {
  const { engine, dialog, info, run } = useDesk();
  const s = useSelection(rows);
  async function add() {
    if (await dialog<boolean>((close) => <PODialog po={null} form={form} close={close} />)) reload();
  }
  async function edit(r?: Row_ | null) {
    r = r ?? s.current;
    if (!r) return;
    const p = await engine.call<Row_>("webui.po_get", [r.id]);
    if (await dialog<boolean>((close) => <PODialog po={p} form={form} close={close} />)) reload();
  }
  async function makeBill() {
    const r = s.current;
    if (!r) return;
    let oid: number;
    try {
      oid = await engine.call<number>("services.next_bill_order", [r.id]);
    } catch (e) {
      return info("PO", String((e as Error).message ?? e));
    }
    await info("Draft made", `Draft order #${oid} made for the next part of PO ${r.po_no}. It opens now - check and 'Save - ready to bill'.`);
    reload();
    openOrder(oid);
  }
  async function bills() {
    const r = s.current;
    if (r) await info(`Bills on PO ${r.po_no}`, await engine.call<string>("webui.po_bills_text", [r.po_no]));
  }
  async function fromTally() {
    const n = await run("Reading Tally …", () => engine.call<number>("services.refresh_tally_sales"));
    if (n !== undefined) {
      reload();
      await info("Tally", `${n} sales bills read from Tally.`);
    }
  }
  return (
    <>
      <Muted>POs that are billed in parts (yearly PO billed monthly / quarterly, milestones, or &apos;as and when&apos; up to the PO value). Any other PO may be billed only once - a second bill on it is stopped automatically.</Muted>
      <Row>
        <Btn text="+ Add PO" kind="primary" onClick={add} />
        <Btn text="Edit" onClick={() => edit()} />
        <Btn text="Make next bill" kind="good" onClick={makeBill} tip="Draft order for the next part of the PO" />
        <Btn text="Bills made…" onClick={bills} />
        <Btn text="Refresh from Tally" onClick={fromTally} />
      </Row>
      <Table cols={PO_COLS} rows={rows} sel={s.sel} setSel={s.setSel} onDouble={edit} multi={false} tint={(d) => ({ color: STATE_COLORS[String(d.state)] ?? "#FFFFFF", col: 0 })} />
    </>
  );
}

// ─── the page ───────────────────────────────────────────────────────────────
const ORDER_COLS: Col[] = [
  ["id", "#", 50, "num"],
  ["status", "Status", 80, "text"],
  ["customer", "Customer", 280, "text"],
  ["po_no", "PO / Ref", 170, "text"],
  ["po_date", "PO date", 90, "date"],
  ["source", "Came by", 85, "text"],
  ["amount", "Taxable", 120, "money"],
  ["bill_date", "Bill date", 90, "date"],
  ["invoice_no", "Invoice", 130, "text"],
  ["created_by", "Entered by", 90, "text"],
  ["remarks", "Remarks", 200, "text"],
];
const DAYS_COLS: Col[] = [
  ["id", "#", 50, "num"],
  ["status", "Status", 80, "text"],
  ["month", "Month", 80, "text"],
  ["resource", "Resource", 160, "text"],
  ["days", "Days", 60, "num"],
  ["ot_days", "OT days", 70, "num"],
  ["amount", "Bill amount", 120, "money"],
  ["told_by", "Told by", 220, "text"],
  ["invoice_no", "Invoice", 130, "text"],
  ["remarks", "Remarks", 200, "text"],
];
const USAGE_COLS: Col[] = [
  ["name", "Resource", 140, "text"],
  ["po_no", "PO", 190, "text"],
  ["date_from", "From", 90, "date"],
  ["date_to", "To", 90, "date"],
  ["rate", "Rate / month", 110, "money"],
  ["po_value", "PO value", 120, "money"],
  ["billed", "Billed so far", 120, "money"],
  ["balance", "Balance", 120, "money"],
  ["notes", "Notes", 300, "text"],
];

export function BillingPage() {
  const desk = useDesk();
  const { engine, dialog, info, ask, pending } = desk;
  const [tab, setTab] = useState("orders");
  const [flt, setFlt] = useState(FILTERS[0]);
  const [search, setSearch] = useState("");
  const [lists, setLists] = useState<Lists>({ orders: [], days: [], po_usage: [], pos: [] });
  const [form, setForm] = useState<FormData_ | null>(null);
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  const os = useSelection(lists.orders);
  const ds = useSelection(lists.days);
  const formRef = useRef<FormData_ | null>(null);

  useEffect(() => {
    let gone = false;
    engine.call<Lists>("webui.billing_lists", [flt, search]).then((l) => !gone && setLists(l), (e) => info("Problem", String(e?.message ?? e)));
    return () => {
      gone = true;
    };
  }, [engine, flt, search, n, info]);

  async function getForm() {
    if (formRef.current) return formRef.current;
    const f = await engine.call<FormData_>("webui.order_form");
    formRef.current = f;
    setForm(f);
    return f;
  }
  useEffect(() => {
    getForm().then(async (f) => {
      const then = pending.current;
      pending.current = null;
      if (then === "new-order") newOrder(f);
      else if (then === "new-days") newDays(f);
      else if (then === "claude-po") claude();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function orderDialog(o: Row_ | null, f?: FormData_) {
    const fm = f ?? (await getForm());
    if (await dialog<boolean>((close) => <OrderDialog order={o} form={fm} close={close} />)) reload();
  }
  const newOrder = (f?: FormData_) => {
    setTab("orders");
    return orderDialog(null, f);
  };
  async function openOrder(id: number) {
    setTab("orders");
    const o = await engine.one("SELECT * FROM orders WHERE id=?", [id]);
    if (o) await orderDialog(o);
  }
  async function editOrder(r?: Row_ | null) {
    r = r ?? os.current;
    if (!r) return;
    if (r.status === "BILLED") return info("Already billed", `This order is billed as ${r.invoice_no}. Make a copy for a new bill.`);
    await orderDialog(await engine.one("SELECT * FROM orders WHERE id=?", [r.id]));
  }
  async function copyOrder() {
    const r = os.current;
    if (r) await orderDialog(await engine.call<Row_>("webui.order_copy", [r.id]));
  }
  async function daysDialog(d: Row_ | null, f?: FormData_) {
    const fm = f ?? (await getForm());
    if (await dialog<boolean>((close) => <DaysDialog rec={d} form={fm} close={close} />)) reload();
  }
  const newDays = (f?: FormData_) => {
    setTab("days");
    return daysDialog(null, f);
  };
  async function editDays(r?: Row_ | null) {
    r = r ?? ds.current;
    if (!r) return;
    if (r.status === "BILLED") return info("Already billed", `Billed as ${r.invoice_no}.`);
    await daysDialog(await engine.one("SELECT * FROM resource_days WHERE id=?", [r.id]));
  }
  async function addAll() {
    await info("Done", await engine.call<string>("webui.add_all_days"));
    reload();
  }
  async function mark(table: string, status: string) {
    const rows = table === "orders" ? os.selected : ds.selected;
    if (!rows.length) return;
    const bad = await engine.call<string[]>("webui.mark", [table, rows.map((r) => r.id), status]);
    if (bad.length) await info("Some rows not marked", bad.join("\n"));
    reload();
  }
  async function remove(table: string) {
    const rows = (table === "orders" ? os.selected : ds.selected).filter((r) => r.status !== "BILLED");
    if (rows.length && (await ask("Delete", `Delete ${rows.length} row(s)? Billed rows are never deleted.`))) {
      await engine.call("webui.remove", [table, rows.map((r) => r.id)]);
      reload();
    }
  }
  async function claude(file?: File) {
    setTab("orders");
    if (await dialog<boolean>((close) => <ClaudePODialog close={close} file={file} />)) reload();
  }
  async function quick(files?: File[]) {
    setTab("orders");
    if (await readPoFiles(desk, files)) reload();
  }
  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    if (files.length === 1) claude(files[0]);
    else quick(files);
  }
  const tint = (d: Row_) => ({ color: STATUS_COLORS[String(d.status)] ?? "#FFFFFF", col: 1 });

  return (
    <div onDragOver={(e) => e.preventDefault()} onDrop={onDrop} style={{ minHeight: "100%" }}>
      <Page title="Billing" subtitle="Enter what has to be billed. Mark it READY - it then waits in 'Approve & Post'.">
        <Tabs
          tabs={[
            ["orders", "Licence & one-off orders"],
            ["days", "Resource days (Microgenesis)"],
            ["pos", "POs billed in parts"],
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === "orders" && (
          <>
            <Muted>Best: &apos;Read PO with Claude&apos; (or drag one PO onto this screen) - Claude chat reads the PO and the Desk makes a DRAFT order from its answer. Check it, then &apos;Save - ready to bill&apos;.</Muted>
            <Row>
              <Btn text="Read PO with Claude" kind="primary" onClick={() => claude()} />
              <Btn text="Quick read (in app)…" onClick={() => quick()} />
              <Btn text="+ Type an order" onClick={() => newOrder()} />
              <Btn text="Edit" onClick={() => editOrder()} />
              <Btn text="Copy as new" onClick={copyOrder} />
              <Btn text="Mark READY" onClick={() => mark("orders", "READY")} />
              <Btn text="Put on HOLD" onClick={() => mark("orders", "HOLD")} />
              <Btn text="Delete" kind="danger" onClick={() => remove("orders")} />
              <Stretch />
              <Text value={search} onChange={setSearch} placeholder="Search customer / PO …" width={220} />
              <Select value={flt} onChange={setFlt} options={FILTERS} />
            </Row>
            <Table cols={ORDER_COLS} rows={lists.orders} sel={os.sel} setSel={os.setSel} onDouble={editOrder} tint={tint} maxHeight="64vh" />
          </>
        )}
        {tab === "days" && (
          <>
            <Row>
              <Btn text="+ Days for a month" kind="primary" onClick={() => newDays()} />
              <Btn text="Edit" onClick={() => editDays()} />
              <Btn text="Add last month for all active resources" onClick={addAll} />
              <Btn text="Mark READY" onClick={() => mark("resource_days", "READY")} />
              <Btn text="Delete" kind="danger" onClick={() => remove("resource_days")} />
            </Row>
            <Table cols={DAYS_COLS} rows={lists.days} sel={ds.sel} setSel={ds.setSel} onDouble={editDays} tint={tint} maxHeight="44vh" />
            <H2>Purchase orders of the resources</H2>
            <Table cols={USAGE_COLS} rows={lists.po_usage} maxHeight={170} />
          </>
        )}
        {tab === "pos" && form && <POTab rows={lists.pos} form={form} reload={reload} openOrder={openOrder} />}
      </Page>
    </div>
  );
}
