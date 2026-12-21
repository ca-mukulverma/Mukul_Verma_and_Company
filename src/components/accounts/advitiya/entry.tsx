"use client";

// The screens that turn the client's own sheets into Tally vouchers (Advitiya SOP: Sales from the Day Sheet,
// expense / consumable vouchers on Purchases, loan interest, salary + EPF, TDS), with the four standard steps.
// The work is the engine's (accounts-engine/mc/mvc/core/entries.py and modules/*.py); this screen only shows it.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Btn, Card, Check, Combo, DeskContext, Modal, Num, Page, Row, Select, Stretch, Strip, Table, Text, copyText, downloadFile, inr, pickFiles, upload, useSelection, type Col } from "../gudakesa/ui";
import { StepTabs, useMc } from "../mc/desk";

interface Entry {
  ledger: string;
  head: string;
  label: string;
  side: "Dr" | "Cr";
  amount: number;
  sure: boolean;
}
interface Voucher {
  vch_type: string;
  date: string;
  narration: string;
  entries: Entry[];
  posted?: string;
  tag?: string;
}
interface SaleLine {
  n: number;
  name: string;
  bill: string;
  remark: string;
  amount: number;
  kind: string;
  cash: number;
  upi: number;
  party: string;
  why: string;
}
interface Draft {
  id: number;
  status: string;
  key: string;
  kind: string;
  date: string;
  title: string;
  amount: number;
  reason: string;
  vouchers: Voucher[];
  problems: { level: string; text: string }[];
  notes: string[];
  lines?: SaleLine[];
  [k: string]: unknown;
}
interface ReportDef {
  key: string;
  title: string;
  tip?: string;
  ask?: { name: string; title: string; kind: "month" | "quarter" | "text"; default?: string }[];
}
interface Need {
  name: string;
  title: string;
  options?: string[];
  kind?: string;
  default?: string;
}

const COLS: Record<string, Col[]> = {
  sales: [
    ["status_word", "Status", 92, "text"],
    ["date", "Date", 92, "date"],
    ["bills", "Bills", 50, "num"],
    ["cash", "Cash", 100, "money"],
    ["upi", "UPI", 100, "money"],
    ["credit", "Credit", 100, "money0"],
    ["amount", "Total", 104, "money"],
    ["reason", "Reason / note", 420, "text"],
  ],
  purchases: [
    ["status_word", "Status", 92, "text"],
    ["date", "Date", 92, "date"],
    ["vno", "Vch no", 60, "text"],
    ["desc", "Description", 220, "text"],
    ["head", "Head", 130, "text"],
    ["party", "Party", 150, "text"],
    ["mode", "Paid by", 64, "text"],
    ["amount", "Amount", 100, "money"],
    ["reason", "Reason / note", 320, "text"],
  ],
  loans: [
    ["status_word", "Status", 92, "text"],
    ["date", "Due date", 92, "date"],
    ["lender", "Loan", 190, "text"],
    ["emi", "EMI", 96, "money"],
    ["principal", "Principal", 96, "money"],
    ["amount", "Interest", 96, "money"],
    ["reason", "Reason / note", 380, "text"],
  ],
  payroll: [
    ["status_word", "Status", 92, "text"],
    ["date", "Month end", 92, "date"],
    ["title", "Month", 140, "text"],
    ["amount", "Gross", 110, "money"],
    ["reason", "Reason / note", 520, "text"],
  ],
  tds: [
    ["status_word", "Status", 92, "text"],
    ["date", "Date", 92, "date"],
    ["party", "Party", 190, "text"],
    ["pan", "PAN", 100, "text"],
    ["section", "Section", 64, "text"],
    ["paid", "Amount paid", 104, "money"],
    ["amount", "TDS", 90, "money"],
    ["reason", "Reason / note", 330, "text"],
  ],
};
const LINE_COLS: Col[] = [
  ["n", "#", 34, "num"],
  ["bill", "Bill", 60, "text"],
  ["name", "Patient", 120, "text"],
  ["remark", "Remark", 140, "text"],
  ["amount", "Amount", 90, "money"],
  ["kind_word", "Booked as", 110, "text"],
  ["why", "Why", 220, "text"],
];
const KIND_WORD: Record<string, string> = { CASH: "Cash", UPI: "UPI", SPLIT: "Cash + UPI", CREDIT: "Credit", FREE: "Not a sale", "": "? not clear" };
const BRING_IN: Record<string, [string, string]> = {
  sales: ["Bring in the Day Sheet…", ".xlsx,.xls,.csv"],
  purchases: ["Bring in the voucher Excel…", ".xlsx,.xls,.csv"],
  loans: ["Bring in a repayment schedule…", ".xlsx,.xls,.csv"],
  payroll: ["Bring in the salary sheet…", ".xlsx,.xls,.csv"],
  tds: ["Bring in the TDS sheet…", ".xlsx,.xls,.csv"],
};
const lastMonth = () => {
  const d = new Date();
  d.setDate(0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export function entryPage(key: string) {
  const P = () => <EntryPage mkey={key} />;
  P.displayName = `Entry_${key}`;
  return P;
}

export function EntryPage({ mkey }: { mkey: string }) {
  const mc = useMc();
  const { engine, st, company, tally } = mc;
  const desk = React.useContext(DeskContext)!;
  const { run, info, ask, prompt, choose, dialog, toast } = desk;
  const menu = st.menu.find((m) => m.key === mkey);
  const texts = st.texts[mkey];
  const notes = st.notes[mkey] ?? [];
  const [step, setStep] = useState("bring_in");
  const [rows, setRows] = useState<Draft[]>([]);
  const [reports, setReports] = useState<ReportDef[]>([]);
  const [msg, setMsg] = useState<{ level: "green" | "amber" | "red" | "grey"; text: string } | null>(null);
  const [ledgers, setLedgers] = useState<string[]>([]);

  const load = useCallback(async () => {
    setRows(await engine.call<Draft[]>("mod_rows", [mkey]));
  }, [engine, mkey]);
  useEffect(() => {
    load().catch((e) => info("Problem", String(e?.message ?? e)));
    engine.call<ReportDef[]>("mod_reports", [mkey]).then(setReports).catch(() => setReports([]));
  }, [load, engine, mkey, info]);
  const needLedgers = useCallback(async () => {
    if (ledgers.length) return ledgers;
    const l = (await engine.call<{ name: string }[]>("ledgers")).map((x) => x.name);
    setLedgers(l);
    return l;
  }, [engine, ledgers]);

  const shown = useMemo(
    () =>
      rows.map((r) => ({
        ...r,
        status_word: st.colours.word[r.status] ?? r.status,
        bills: r.lines?.length ?? "",
        title: r.title,
      })),
    [rows, st.colours.word]
  );
  const { sel, setSel, selected, current } = useSelection(shown);
  const counts = useMemo(() => {
    const c: Record<string, number> = { green: 0, amber: 0, red: 0, grey: 0 };
    for (const r of rows) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [rows]);
  const loaded = tally?.state === "loaded";
  const ids = selected.map((r) => r.id);

  // ① Bring in ------------------------------------------------------------------------------------------------
  async function bringIn() {
    const [label, accept] = BRING_IN[mkey] ?? ["Bring in…", ".xlsx,.xls,.csv"];
    const [file] = await pickFiles(accept);
    if (!file) return;
    const path = await upload(engine, `${company.code}/inbox`, file);
    let kw: Record<string, unknown> = {};
    for (let i = 0; i < 5; i++) {
      const r = await run(`${label.replace("…", "")}: ${file.name} …`, () => engine.call<Record<string, unknown>>("mod_bring_in", [mkey, path], kw));
      if (!r) return;
      if (r.blocked) {
        setMsg({ level: "red", text: `✖ ${r.message}` });
        return;
      }
      if (r.confirm) {
        if (!(await ask("Please confirm the file", `${r.message}\n\nUse this file?`))) return;
        kw = { ...kw, confirmed: true };
        continue;
      }
      if (r.need) {
        const n = r.need as Need;
        const v = n.options ? await choose(n.title, "", n.options) : await prompt(n.title, n.kind === "month" ? "As YYYY-MM, e.g. 2026-11" : "", n.default ?? (n.kind === "month" ? lastMonth() : ""));
        if (!v) return;
        kw = { ...kw, [n.name]: v };
        continue;
      }
      setMsg({ level: "green", text: `✓ ${r.message}` });
      await load();
      setStep("check");
      return;
    }
  }

  // ② Check -----------------------------------------------------------------------------------------------------
  async function chooseLedger() {
    if (!ids.length) return toast("Select lines first");
    const heads = await engine.call<{ head: string; label: string; ledger: string; sure: boolean }[]>("mod_heads", [mkey, ids]);
    const l = await needLedgers();
    const out = await dialog<{ head: string; ledger: string; remember: boolean }>((close) => <HeadBox heads={heads} ledgers={l} close={close} />);
    if (!out) return;
    await run("Saving …", () => engine.call("mod_set_ledger", [mkey, ids, out.head, out.ledger, out.remember]));
    load();
  }
  async function act(name: string, title: string) {
    if (!ids.length) return toast("Select lines first");
    await run(title, () => engine.call(name, [mkey, ids]));
    load();
  }
  async function markInTally() {
    if (!ids.length) return toast("Select lines first");
    const note = await prompt("Already in Tally", "Write where it is in Tally (e.g. 'Receipt 145, entered by hand'). Nothing will be posted for these.");
    if (!note) return;
    await run("Saving …", () => engine.call("mod_mark_in_tally", [mkey, ids, note]));
    load();
  }
  async function remove() {
    if (!ids.length) return toast("Select lines first");
    if (!(await ask("Remove", `Remove ${ids.length} entr(ies) from the desk? (Nothing changes in Tally.)`))) return;
    await run("Removing …", () => engine.call("mod_remove", [mkey, ids]));
    load();
  }
  async function addQuestion() {
    const t = await prompt(`Question for ${st.contact || "the client"}`, "Write the doubt. All questions go to the client together (Reports & Send → Questions).", current ? `${current.title}: ` : "", { multiline: true });
    if (!t) return;
    await run("Saving …", () => engine.call("question_add", [t, mkey]));
    toast("Added to the Questions list");
  }

  // ③ Post ------------------------------------------------------------------------------------------------------
  async function post() {
    const green = rows.filter((r) => r.status === "green");
    if (!green.length) return info(st.words.post, "Nothing ready to post. Only green lines can be posted.");
    if (!loaded) return info(st.words.post, `${company.tally_name} is not open in Tally – posting is blocked.\nIn TallyPrime press F3 and open it, then F5 here.`);
    const n = green.reduce((s, r) => s + r.vouchers.filter((v) => !v.posted).length, 0);
    if (!(await ask(st.words.post, `Post ${n} voucher(s) (${green.length} line(s)) to\n\n${company.tally_name}\n\nin Tally?`))) return;
    const r = await run(`Posting to ${company.tally_name} …`, () => engine.call<{ posted: number; failed: { line: string; why: string }[] }>("mod_post", [mkey, green.map((g) => g.id)]));
    if (r) await info(st.words.post, `Posted: ${r.posted}` + (r.failed.length ? `\nNot posted: ${r.failed.length}\n` + r.failed.map((f) => `• ${f.line}: ${f.why}`).join("\n") : ""));
    load();
    mc.checkTally();
  }

  // ④ Report ------------------------------------------------------------------------------------------------------
  async function report(d: ReportDef) {
    const args: Record<string, string> = {};
    for (const a of d.ask ?? []) {
      const v = await prompt(d.title, a.title + (a.kind === "month" ? " (YYYY-MM)" : ""), a.default ?? (a.kind === "month" ? lastMonth() : ""));
      if (!v) return;
      args[a.name] = v.trim();
    }
    const r = await run(`${d.title} …`, () => engine.call<{ message: string; files?: string[]; copy?: string; draft?: string }>("mod_report", [mkey, d.key, args]));
    if (!r) return;
    for (const f of r.files ?? []) await downloadFile(engine, f);
    if (r.copy) {
      try {
        await copyText(r.copy);
      } catch {
        /* shown below */
      }
    }
    await info(d.title, r.message + (r.copy ? `\n\n(copied)\n${r.copy}` : ""));
    if (r.draft) {
      await load();
      setStep("check");
    }
  }

  const tint = (r: Draft) => ({ color: st.colours.bg[r.status] ?? "white" });
  const template = reports.filter((r) => r.key === "template");
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ flex: 1, overflow: "auto" }}>
        <Page title={menu?.name ?? mkey} subtitle={`${company.tally_name} · ${menu?.name ?? mkey}`}>
          <StepTabs value={step} onChange={setStep} />
          {notes.map((nt) => (
            <Strip key={nt} level="amber">
              Client specific: {nt}
            </Strip>
          ))}
          {step === "bring_in" && (
            <>
              <span className="gk-muted">{texts?.bring_in}</span>
              <Row>
                <Btn text={BRING_IN[mkey]?.[0] ?? "Bring in…"} kind="primary" onClick={bringIn} />
                {template.map((t) => (
                  <Btn key={t.key} text={t.title} onClick={() => report(t)} tip={t.tip} />
                ))}
              </Row>
              {msg && <Strip level={msg.level}>{msg.text}</Strip>}
              <span className="gk-muted">
                On the desk now: {rows.length} · Ready {counts.green} · Please check {counts.amber} · Blocked {counts.red} · In Tally {counts.grey}
              </span>
            </>
          )}
          {step === "check" && (
            <>
              <span className="gk-muted">{texts?.check}</span>
              <Row>
                <Btn text="Choose ledger…" onClick={chooseLedger} tip="Choose the Tally ledger for a head (cash, UPI, an expense, a party …); remembered for next time" />
                <Btn text="Accept (checked)" onClick={() => act("mod_accept", "Saving …")} tip="The guessed ledgers are right and the amber points are checked" />
                {mkey === "sales" && <Btn text="Bill: cash / UPI / credit…" onClick={() => current && classifyBill(current)} tip="Tell how one bill of the day was paid" />}
                <Btn text="Already in Tally…" onClick={markInTally} />
                <Btn text="Question for client…" onClick={addQuestion} />
                <Btn text="Remove" kind="danger" onClick={remove} />
                <Stretch />
                <span className="gk-muted">
                  {sel.length} selected · Ready {counts.green} · Please check {counts.amber} · Blocked {counts.red} · In Tally {counts.grey}
                </span>
              </Row>
              <div style={{ display: "flex", gap: 12, alignItems: "stretch" }}>
                <div style={{ flex: 3, minWidth: 0 }}>
                  <Table cols={COLS[mkey] ?? COLS.payroll} rows={shown} sel={sel} setSel={setSel} tint={tint} maxHeight="60vh" />
                </div>
                <div className="gk-card" style={{ flex: 2, minWidth: 320, maxHeight: "60vh", overflow: "auto" }}>
                  {current ? <Detail d={current} /> : <span className="gk-muted">Click a line to see its vouchers here.</span>}
                </div>
              </div>
            </>
          )}
          {step === "post" && (
            <>
              <span className="gk-muted">{texts?.post}</span>
              <Card>
                <div className="gk-h2">
                  Ready {counts.green} · Please check {counts.amber} · Blocked {counts.red} · Already in Tally {counts.grey}
                </div>
                {!loaded && <Strip level="red">{company.tally_name} is not open in Tally – posting is blocked. In TallyPrime press F3 and open it, then F5 here.</Strip>}
              </Card>
            </>
          )}
          {step === "report" && (
            <>
              <span className="gk-muted">{texts?.report}</span>
              <Card title="Reports">
                {reports.length === 0 && <span className="gk-muted">Nothing to make here.</span>}
                {reports.map((r) => (
                  <Row key={r.key}>
                    <Btn text={r.title} kind="primary" onClick={() => report(r)} tip={r.tip} />
                    <span className="gk-muted">{r.tip}</span>
                  </Row>
                ))}
              </Card>
              {mkey === "tds" && <Challans />}
            </>
          )}
        </Page>
      </div>
      <div style={{ background: "white", borderTop: "1px solid #E3E8F0", padding: "10px 26px", display: "flex", gap: 8, alignItems: "center" }}>
        <Btn
          text={`${st.words.refresh}  (F5)`}
          onClick={() => {
            mc.checkTally();
            load();
          }}
        />
        <span className="gk-stretch" />
        <button
          type="button"
          className="gk-btn mc-post"
          disabled={!counts.green || !loaded}
          onClick={post}
          title={!loaded ? `${company.tally_name} is not open in Tally – posting is blocked` : !counts.green ? "Nothing ready. Only green lines can be posted." : `Post ${counts.green} line(s) to ${company.tally_name}`}
        >
          {st.words.post} ({counts.green})
        </button>
      </div>
    </div>
  );

  async function classifyBill(day: Draft) {
    if (!day.lines) return;
    const parties = await engine.call<string[]>("sales_parties");
    const out = await dialog<{ n: number; kind: string; cash: number; upi: number; party: string }>((close) => <BillBox day={day} parties={parties} close={close} />);
    if (!out) return;
    await run("Saving …", () => engine.call("sales_classify", [day.id, out.n, out.kind, out.cash, out.upi, out.party]));
    load();
  }
}

function Detail({ d }: { d: Draft }) {
  const { st } = useMc();
  const lines = useMemo(() => (d.lines ?? []).map((l) => ({ ...l, kind_word: KIND_WORD[l.kind] ?? l.kind })), [d.lines]);
  return (
    <>
      <b>
        {st.colours.word[d.status]} · {d.title}
      </b>
      <span>{d.reason}</span>
      {d.problems.map((p, i) => (
        <Strip key={i} level={p.level === "red" ? "red" : "amber"}>
          {p.text}
        </Strip>
      ))}
      {d.notes.length > 0 && <div className="gk-muted">{d.notes.join(" · ")}</div>}
      {d.vouchers.map((v, i) => (
        <div key={i} style={{ borderTop: "1px solid #E3E8F0", paddingTop: 6 }}>
          <div>
            <b>{v.vch_type}</b> {v.date} {v.posted ? <span style={{ color: "#1E6B45" }}>· in Tally ({v.posted})</span> : null}
          </div>
          <div className="gk-muted" style={{ fontSize: 12 }}>
            {v.narration}
          </div>
          {v.entries.map((e, j) => (
            <div key={j} style={{ display: "flex", gap: 8 }}>
              <span style={{ width: 24 }}>{e.side}</span>
              <span style={{ flex: 1, color: e.ledger ? (e.sure ? undefined : "#8A5300") : "#A3231B" }} title={e.label}>
                {e.ledger || `? ${e.label}`}
                {e.ledger && !e.sure ? " (guessed)" : ""}
              </span>
              <span>{inr(e.amount)}</span>
            </div>
          ))}
        </div>
      ))}
      {lines.length > 0 && (
        <>
          <div className="gk-muted">Bills of the day</div>
          <Table cols={LINE_COLS} rows={lines} maxHeight={260} tint={(l) => (l.kind ? null : { color: st.colours.bg.amber })} />
        </>
      )}
    </>
  );
}

function HeadBox({ heads, ledgers, close }: { heads: { head: string; label: string; ledger: string; sure: boolean }[]; ledgers: string[]; close: (v: { head: string; ledger: string; remember: boolean } | null) => void }) {
  const first = heads.find((h) => !h.ledger) ?? heads.find((h) => !h.sure) ?? heads[0];
  const [head, setHead] = useState(first?.head ?? "");
  const cur = heads.find((h) => h.head === head);
  const [l, setL] = useState(cur?.ledger ?? "");
  const [remember, setRemember] = useState(true);
  return (
    <Modal title="Choose ledger" width={640} foot={[<Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="o" text="OK" kind="primary" onClick={() => head && l && close({ head, ledger: l, remember })} />]}>
      <div>For which part of the entry?</div>
      <Select
        value={head}
        onChange={(h) => {
          setHead(h);
          setL(heads.find((x) => x.head === h)?.ledger ?? "");
        }}
        options={heads.map((h) => h.head)}
        labels={Object.fromEntries(heads.map((h) => [h.head, `${h.label} → ${h.ledger || "?"}${h.ledger && !h.sure ? " (guessed)" : ""}`]))}
        width="100%"
      />
      <Combo value={l} onChange={setL} items={ledgers} width="100%" placeholder="Type to find the ledger in Tally" />
      <Check checked={remember} onChange={setRemember} label="Remember for every entry (all months)" />
    </Modal>
  );
}

function BillBox({ day, parties, close }: { day: Draft; parties: string[]; close: (v: { n: number; kind: string; cash: number; upi: number; party: string } | null) => void }) {
  const lines = day.lines ?? [];
  const first = lines.find((l) => !l.kind) ?? lines[0];
  const [n, setN] = useState(first?.n ?? 1);
  const line = lines.find((l) => l.n === n);
  const [kind, setKind] = useState("CASH");
  const [cash, setCash] = useState(0);
  const [upi, setUpi] = useState(0);
  const [party, setParty] = useState(parties.find((p) => /madhuban/i.test(p)) ?? parties[0] ?? "");
  return (
    <Modal
      title={`Bill of ${day.title}`}
      width={640}
      foot={[<Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="o" text="OK" kind="primary" onClick={() => close({ n, kind, cash, upi, party })} />]}
    >
      <Select value={String(n)} onChange={(v) => setN(Number(v))} options={lines.map((l) => String(l.n))} labels={Object.fromEntries(lines.map((l) => [String(l.n), `#${l.n} ${l.bill || ""} ${l.name || ""} · ${inr(l.amount)} · remark "${l.remark}" · ${KIND_WORD[l.kind] ?? l.kind}`]))} width="100%" />
      <div className="gk-muted">{line?.why}</div>
      <Select value={kind} onChange={setKind} options={["CASH", "UPI", "SPLIT", "CREDIT", "FREE"]} labels={{ CASH: "Cash", UPI: "UPI / Paytm", SPLIT: "Cash + UPI (split)", CREDIT: "Credit sale to a party", FREE: "Not a sale (free / cancelled)" }} width="100%" />
      {kind === "SPLIT" && (
        <Row>
          <span>Cash</span>
          <Num value={cash} onChange={setCash} />
          <span>UPI</span>
          <Num value={upi} onChange={setUpi} />
          <span className="gk-muted">bill {inr(line?.amount ?? 0)}</span>
        </Row>
      )}
      {kind === "CREDIT" && <Combo value={party} onChange={setParty} items={parties} width="100%" placeholder="Party (e.g. Madhuban Hospital)" />}
    </Modal>
  );
}

// TDS ④: the challans the client paid itself (for the return)
function Challans() {
  const { engine } = useMc();
  const { run, toast, ask } = React.useContext(DeskContext)!;
  const [list, setList] = useState<{ date: string; section: string; amount: number; bsr: string; number: string; note: string; by: string }[]>([]);
  const [f, setF] = useState({ date: "", section: "194J", amount: 0, bsr: "", number: "" });
  const load = useCallback(() => engine.call<typeof list>("tds_challans").then(setList), [engine]);
  useEffect(() => {
    load().catch(() => setList([]));
  }, [load]);
  return (
    <Card title="Challans paid by the client (for the return)">
      <Row>
        <Text value={f.date} onChange={(v) => setF({ ...f, date: v })} placeholder="Date (DD-MM-YYYY)" width={140} />
        <Text value={f.section} onChange={(v) => setF({ ...f, section: v })} placeholder="Section" width={80} />
        <Num value={f.amount} onChange={(v) => setF({ ...f, amount: v })} />
        <Text value={f.bsr} onChange={(v) => setF({ ...f, bsr: v })} placeholder="BSR code" width={110} />
        <Text value={f.number} onChange={(v) => setF({ ...f, number: v })} placeholder="Challan no" width={110} />
        <Btn
          text="Add challan"
          kind="primary"
          onClick={async () => {
            const r = await run("Saving …", () => engine.call("tds_add_challan", [f.date, f.section, f.amount, f.bsr, f.number]));
            if (r !== undefined) {
              toast("Challan added");
              setF({ ...f, amount: 0, bsr: "", number: "" });
              load();
            }
          }}
        />
      </Row>
      <Table
        cols={[
          ["date", "Date", 92, "date"],
          ["section", "Section", 70, "text"],
          ["amount", "Amount", 100, "money"],
          ["bsr", "BSR", 90, "text"],
          ["number", "Challan no", 100, "text"],
          ["by", "Written by", 120, "text"],
        ]}
        rows={list}
        maxHeight={240}
        onDouble={async (r) => {
          const i = list.indexOf(r);
          if (!(await ask("Remove challan", `Remove the challan of ${r.date} (${r.section}, ${inr(r.amount)})?`))) return;
          await run("Removing …", () => engine.call("tds_remove_challan", [i]));
          load();
        }}
      />
      <span className="gk-muted">Double-click a challan to remove it.</span>
    </Card>
  );
}
