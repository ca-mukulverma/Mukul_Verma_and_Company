"use client";

// Bank (SOP section 4) in the Mangalnath & Clump Desk window, with the four standard steps:
// ① Bring in the statement  ② Check (ledger / Suspense / ★ split receipt)  ③ Post to Tally
// ④ Report / Send: balance tie-up and the Suspense list for the client's person (Excel, PDF, phone link), answers, clearing.
// The work is the engine's (accounts-engine/mc/mvc/modules/bank.py, suspense.py); this screen only shows it.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Btn, Card, Check, Combo, DeskContext, Modal, Num, Page, Row, Stretch, Strip, Table, downloadFile, inr, openFile, pickFiles, upload, useSelection, type Col } from "../gudakesa/ui";
import { StepTabs, useMc } from "./desk";

interface Line {
  id: number;
  status: string;
  date: string;
  narration: string;
  ref: string;
  debit: number;
  credit: number;
  direction: "IN" | "OUT";
  amount: number;
  bank_ledger: string;
  ledger: string;
  vch_type: string;
  confidence: string;
  note: string;
  reason: string;
  to_suspense: boolean;
  splits: { ledger: string; side: string; amount: number }[];
  dup: string;
  [k: string]: unknown;
}
interface SusItem {
  id: number;
  ref: string;
  date: string;
  vch_type: string;
  vch_no: string;
  bank: string;
  narration: string;
  amount: number;
  direction: "IN" | "OUT";
  status: string;
  answer: string | null;
  ledger: string | null;
  [k: string]: unknown;
}

const LINE_COLS: Col[] = [
  ["status_word", "Status", 92, "text"],
  ["date", "Date", 92, "date"],
  ["inout", "In / Out", 62, "text"],
  ["amount", "Amount", 104, "money"],
  ["ledger", "Ledger", 200, "text"],
  ["narration", "Narration (bank)", 280, "text"],
  ["reason", "Reason / note", 360, "text"],
];
const SUS_COLS: Col[] = [
  ["ref", "Ref", 52, "text"],
  ["status", "Status", 86, "text"],
  ["date", "Date", 92, "date"],
  ["amount", "Amount", 104, "money"],
  ["inout", "In / Out", 60, "text"],
  ["narration", "Narration", 250, "text"],
  ["answer", "Answer", 200, "text"],
  ["ledger", "Ledger", 180, "text"],
  ["bank", "Bank", 140, "text"],
];
const SUS_COLOUR: Record<string, string> = { OPEN: "amber", ASKED: "amber", ANSWERED: "green", CLEARED: "grey", EXPLAINED: "grey" };

export function BankPage() {
  const mc = useMc();
  const { engine, st, company, tally } = mc;
  const desk = React.useContext(DeskContext)!;
  const { run, info, ask, prompt, choose, dialog, toast } = desk;
  const [step, setStep] = useState("bring_in");
  const [rows, setRows] = useState<Line[]>([]);
  const [ledgers, setLedgers] = useState<string[]>([]);
  const [statements, setStatements] = useState<Record<string, unknown>[]>([]);
  const [msg, setMsg] = useState<{ level: "green" | "amber" | "red" | "grey"; text: string } | null>(null);
  const texts = st.texts.bank;

  const load = useCallback(async () => {
    const r = await engine.call<Line[]>("bank_rows");
    setRows(r);
    setStatements(await engine.call<Record<string, unknown>[]>("bank_statements"));
  }, [engine]);
  useEffect(() => {
    load().catch((e) => info("Problem", String(e?.message ?? e)));
  }, [load, info]);
  const needLedgers = useCallback(async () => {
    if (ledgers.length) return ledgers;
    const l = (await engine.call<{ name: string }[]>("ledgers")).map((x) => x.name);
    setLedgers(l);
    return l;
  }, [engine, ledgers]);

  const shown = useMemo(
    () => rows.map((r) => ({ ...r, status_word: st.colours.word[r.status] ?? r.status, inout: r.direction === "IN" ? "In" : "Out" })),
    [rows, st.colours.word]
  );
  const { sel, setSel, selected, current } = useSelection(shown);
  const counts = useMemo(() => {
    const c: Record<string, number> = { green: 0, amber: 0, red: 0, grey: 0 };
    for (const r of rows) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [rows]);
  const loaded = tally?.state === "loaded";
  const notes = st.notes.bank ?? [];

  // ① Bring in ------------------------------------------------------------------------------------------------
  async function bringIn() {
    const [file] = await pickFiles(".xlsx,.xls,.csv,.pdf,.txt,.htm,.html");
    if (!file) return;
    const path = await upload(engine, `${company.code}/inbox`, file);
    let kw: Record<string, unknown> = {};
    for (let i = 0; i < 4; i++) {
      const r = await run(`Bringing in ${file.name} …`, () => engine.call<Record<string, unknown>>("bank_bring_in", [path], kw), {
        onFail: (e) => {
          if (/password/i.test(e)) {
            kw = { ...kw, need_password: true };
            return true;
          }
          return false;
        },
      });
      if (kw.need_password && !r) {
        const pw = await prompt("Statement password", "This PDF statement is password protected. Enter the password the bank gave (it is not saved).", "", { password: true });
        if (!pw) return;
        kw = { ...kw, password: pw };
        delete kw.need_password;
        continue;
      }
      if (!r) return;
      if (r.blocked) {
        setMsg({ level: "red", text: `✖ ${r.message}` });
        return info("This file is for another company", String(r.message));
      }
      if (r.confirm) {
        if (!(await ask("Please confirm the file", `${r.message}\n\nUse this file?`))) return;
        kw = { ...kw, confirmed: true };
        continue;
      }
      if (r.need_bank) {
        const b = await choose("Which bank?", `${r.message}\n\nThe statement does not show an account number of ${company.tally_name}.`, r.banks as string[]);
        if (!b) return;
        kw = { ...kw, bank_ledger: b, confirmed: true };
        continue;
      }
      setMsg({ level: r.opening_ok === false ? "amber" : "green", text: `✓ ${r.message}` });
      await load();
      setStep("check");
      return;
    }
  }

  // ② Check -----------------------------------------------------------------------------------------------------
  const ids = selected.map((r) => r.id);
  async function chooseLedger() {
    if (!ids.length) return toast("Select lines first");
    const l = await needLedgers();
    const out = await dialog<{ ledger: string; remember: boolean }>((close) => <LedgerBox ledgers={l} first={selected[0]} close={close} />);
    if (!out) return;
    await run("Saving …", () => engine.call("bank_set_ledger", [ids, out.ledger, out.remember]));
    load();
  }
  async function action(name: string, title: string) {
    if (!ids.length) return toast("Select lines first");
    await run(title, () => engine.call(name, [ids]));
    load();
  }
  async function markInTally() {
    if (!ids.length) return toast("Select lines first");
    const note = await prompt("Already in Tally", "Write where it is in Tally (e.g. 'Payment 145 by Ramesh'). Nothing will be posted for these lines.");
    if (!note) return;
    await run("Saving …", () => engine.call("bank_mark_in_tally", [ids, note]));
    load();
  }
  async function removeLines() {
    if (!ids.length) return toast("Select lines first");
    if (!(await ask("Remove lines", `Remove ${ids.length} line(s) from the desk? (Nothing changes in Tally.)`))) return;
    await run("Removing …", () => engine.call("bank_remove", [ids]));
    load();
  }
  async function splitReceipt() {
    const row = current;
    if (!row || row.direction !== "IN") return info("★ Split receipt", "Select one line where money came in (e.g. a BMC / DFO payment).");
    const opts = await run("Reading ledgers …", () =>
      engine.call<{ tds: string[]; gst_tds: string[]; deposit: string[]; withheld: string[]; all: string[]; parties: string[] }>("bank_split_ledgers")
    );
    if (!opts) return;
    const out = await dialog<{ party: string; gross: number; ded: Record<string, number> }>((close) => <SplitBox row={row} opts={opts} close={close} />);
    if (!out) return;
    await run("Saving the split …", () => engine.call("bank_split", [row.id, out.party, out.gross, out.ded]));
    load();
  }

  // ③ Post ------------------------------------------------------------------------------------------------------
  async function post() {
    const green = rows.filter((r) => r.status === "green");
    if (!green.length) return info(st.words.post, "Nothing ready to post. Only green lines can be posted.");
    if (!loaded) return info(st.words.post, `${company.tally_name} is not open in Tally – posting is blocked.\nIn TallyPrime press F3 and open it, then F5 here.`);
    if (!(await ask(st.words.post, `Post ${green.length} entries to\n\n${company.tally_name}\n\nin Tally?`))) return;
    const r = await run(`Posting to ${company.tally_name} …`, () => engine.call<{ posted: number; failed: { line: string; why: string }[] }>("bank_post", [green.map((g) => g.id)]));
    if (r) await info(st.words.post, `Posted: ${r.posted}` + (r.failed.length ? `\nNot posted: ${r.failed.length}\n` + r.failed.map((f) => `• ${f.line}: ${f.why}`).join("\n") : ""));
    load();
    mc.checkTally();
  }

  const tint = (r: Line) => ({ color: st.colours.bg[r.status] ?? "white" });
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ flex: 1, overflow: "auto" }}>
        <Page title="Bank" subtitle={`${company.tally_name} · Bank · ${company.bank_hint}`}>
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
                <Btn text="Bring in a statement…" kind="primary" onClick={bringIn} />
              </Row>
              {msg && <Strip level={msg.level}>{msg.text}</Strip>}
              <Card title="Statements brought in">
                <Table
                  cols={[
                    ["bank_ledger", "Bank", 230, "text"],
                    ["first", "From", 95, "date"],
                    ["last", "To", 95, "date"],
                    ["lines", "Lines", 60, "num"],
                    ["opening", "Opening (statement)", 140, "money"],
                    ["tally_opening", "Opening (Tally)", 130, "money"],
                    ["closing", "Closing (statement)", 140, "money"],
                    ["file", "File", 260, "text"],
                    ["by", "By", 100, "text"],
                  ]}
                  rows={statements}
                  maxHeight={260}
                />
              </Card>
            </>
          )}
          {step === "check" && (
            <>
              <span className="gk-muted">{texts?.check}</span>
              <Row>
                <Btn text="Choose ledger…" onClick={chooseLedger} />
                <Btn text="Accept suggestion" onClick={() => action("bank_accept", "Saving …")} tip="Agree with the amber suggestion / the statement amount" />
                <Btn text={`Send to ${st.words.suspense}`} onClick={() => action("bank_suspense", "Saving …")} tip="SOP: a line whose narration is not clear goes to Suspense" />
                <Btn text="Already in Tally…" onClick={markInTally} />
                <Btn text="Remove lines" kind="danger" onClick={removeLines} />
                <Stretch />
                <span className="gk-muted">
                  {sel.length} selected · Ready {counts.green} · Please check {counts.amber} · Blocked {counts.red} · Already in Tally {counts.grey}
                </span>
              </Row>
              <div style={{ display: "flex", gap: 12, alignItems: "stretch" }}>
                <div style={{ flex: 3, minWidth: 0 }}>
                  <Table cols={LINE_COLS} rows={shown} sel={sel} setSel={setSel} tint={tint} maxHeight="58vh" />
                </div>
                <div className="gk-card" style={{ flex: 1, minWidth: 260, maxHeight: "58vh", overflow: "auto" }}>
                  {current ? (
                    <>
                      <b>{st.colours.word[current.status]}</b>
                      <span>{current.reason}</span>
                      <div className="gk-muted">Narration</div>
                      <div>{current.narration}</div>
                      <div className="gk-muted">UTR / ref</div>
                      <div>{current.ref || "—"}</div>
                      <div className="gk-muted">Amount</div>
                      <div>
                        {inr(current.amount)} {current.direction === "IN" ? "in" : "out"} · {current.bank_ledger}
                      </div>
                      <div className="gk-muted">Entry</div>
                      <div>
                        {current.vch_type || (current.direction === "IN" ? "Receipt" : "Payment")} → {current.ledger || "—"}
                      </div>
                      {current.splits?.length > 0 && (
                        <>
                          <div className="gk-muted">Split</div>
                          {current.splits.map((s, i) => (
                            <div key={i}>
                              {s.side} {s.ledger} {inr(s.amount)}
                            </div>
                          ))}
                        </>
                      )}
                    </>
                  ) : (
                    <span className="gk-muted">Click a line to see its full detail here.</span>
                  )}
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
          {step === "report" && <ReportStep />}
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
        {st.star
          .filter((s) => s.module === "bank")
          .map((s) => (
            <button key={s.key} type="button" className="gk-btn mc-star" title={s.tip} onClick={splitReceipt}>
              ★ {s.text}
            </button>
          ))}
        <button
          type="button"
          className="gk-btn mc-post"
          disabled={!counts.green || !loaded}
          onClick={post}
          title={!loaded ? `${company.tally_name} is not open in Tally – posting is blocked` : !counts.green ? "Nothing ready. Only green lines can be posted." : `Post ${counts.green} entries to ${company.tally_name}`}
        >
          {st.words.post} ({counts.green})
        </button>
      </div>
    </div>
  );
}

function LedgerBox({ ledgers, first, close }: { ledgers: string[]; first: Line; close: (v: { ledger: string; remember: boolean } | null) => void }) {
  const [l, setL] = useState(first?.ledger || "");
  const [remember, setRemember] = useState(true);
  return (
    <Modal title="Choose ledger" width={620} foot={[<Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="o" text="OK" kind="primary" onClick={() => l && close({ ledger: l, remember })} />]}>
      <div className="gk-muted">{first?.narration}</div>
      <Combo value={l} onChange={setL} items={ledgers} width="100%" placeholder="Type to find the ledger in Tally" />
      <Check checked={remember} onChange={setRemember} label="Remember for next time (same party in the narration)" />
    </Modal>
  );
}

function SplitBox({
  row,
  opts,
  close,
}: {
  row: Line;
  opts: { tds: string[]; gst_tds: string[]; deposit: string[]; withheld: string[]; all: string[]; parties: string[] };
  close: (v: { party: string; gross: number; ded: Record<string, number> } | null) => void;
}) {
  const [party, setParty] = useState(row.ledger || opts.parties[0] || "");
  const [gross, setGross] = useState<number>(row.amount);
  const [lines, setLines] = useState<{ ledger: string; amount: number }[]>([
    { ledger: opts.tds.find((x) => !/GST/i.test(x)) ?? "", amount: 0 },
    { ledger: opts.gst_tds[0] ?? "", amount: 0 },
    { ledger: opts.deposit[0] ?? "", amount: 0 },
    { ledger: opts.withheld[0] ?? "", amount: 0 },
    { ledger: "", amount: 0 },
  ]);
  const ded = lines.reduce((s, l) => s + (l.amount || 0), 0);
  const diff = Math.round((gross - ded - row.amount) * 100) / 100;
  const set = (i: number, k: "ledger" | "amount", v: string | number) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  return (
    <Modal
      title="★ Split receipt"
      width={760}
      foot={[
        <Btn key="c" text="Cancel" onClick={() => close(null)} />,
        <Btn
          key="o"
          text="Save split"
          kind="primary"
          disabled={!party || diff !== 0}
          onClick={() => {
            const d: Record<string, number> = {};
            for (const l of lines) if (l.ledger && l.amount > 0) d[l.ledger] = (d[l.ledger] ?? 0) + l.amount;
            close({ party, gross, ded: d });
          }}
        />,
      ]}
    >
      <div className="gk-muted">
        {row.date} · {row.narration}
      </div>
      <div>
        Bank received <b>{inr(row.amount)}</b>. Enter the bill&apos;s gross amount and what the department deducted (from the payment memorandum). The party is credited the gross; each deduction is debited to its ledger.
      </div>
      <Row>
        <span style={{ width: 120 }}>Party</span>
        <Combo value={party} onChange={setParty} items={opts.parties.length ? opts.parties : opts.all} width={420} />
      </Row>
      <Row>
        <span style={{ width: 120 }}>Gross amount</span>
        <Num value={gross} onChange={setGross} />
      </Row>
      {lines.map((l, i) => (
        <Row key={i}>
          <span style={{ width: 120 }}>Deduction {i + 1}</span>
          <Combo value={l.ledger} onChange={(v) => set(i, "ledger", v)} items={opts.all} width={420} placeholder="Ledger (TDS, GST TDS, security deposit, withheld …)" />
          <Num value={l.amount} onChange={(v) => set(i, "amount", v)} />
        </Row>
      ))}
      <Strip level={diff === 0 ? "green" : "red"}>{diff === 0 ? "Gross − deductions = amount received. ✓" : `Gross − deductions is ${inr(gross - ded)}, but the bank received ${inr(row.amount)} (difference ${inr(diff)}).`}</Strip>
    </Modal>
  );
}

// ④ Report / Send: tie-up + Suspense --------------------------------------------------------------------------------
function ReportStep() {
  const { engine, st, company, tally } = useMc();
  const desk = React.useContext(DeskContext)!;
  const { run, info, ask, prompt, toast } = desk;
  const [all, setAll] = useState(false);
  const [items, setItems] = useState<SusItem[]>([]);
  const [ledgers, setLedgers] = useState<string[]>([]);
  const [link, setLink] = useState("");
  const who = st.contact || "the client";
  const load = useCallback(() => engine.call<SusItem[]>("sus_items", [all]).then(setItems), [engine, all]);
  useEffect(() => {
    load().catch(() => setItems([]));
  }, [load]);
  const shown = useMemo(() => items.map((i) => ({ ...i, inout: i.direction === "IN" ? "In" : "Out" })), [items]);
  const { sel, setSel, selected, current } = useSelection(shown);
  const total = (d: string) => items.filter((i) => i.direction === d && ["OPEN", "ASKED", "ANSWERED"].includes(i.status)).reduce((s, i) => s + i.amount, 0);
  const answered = items.filter((i) => i.status === "ANSWERED");
  const loaded = tally?.state === "loaded";

  async function tieUp() {
    const r = await run("Checking the balance with Tally …", () => engine.call<{ ok: boolean; message: string }>("bank_tie_up"));
    if (r) info("Balance tie-up", (r.ok ? "✓ " : "✖ ") + r.message);
  }
  async function makeList() {
    const r = await run("Making the Suspense list …", () => engine.call<{ xlsx: string; pdf: string | null; count: number; caption: string }>("sus_make_list"));
    if (!r) return;
    await downloadFile(engine, r.xlsx);
    if (r.pdf) await openFile(engine, r.pdf);
    try {
      await navigator.clipboard.writeText(r.caption);
    } catch {
      /* the message can be typed */
    }
    await info("Suspense list", `${r.count} entries.\nThe Excel is downloaded${r.pdf ? " and the PDF opened" : ""}. The WhatsApp message is copied:\n\n${r.caption}`);
    load();
  }
  async function readReply() {
    const [file] = await pickFiles(".xlsx");
    if (!file) return;
    const path = await upload(engine, `${company.code}/inbox`, file);
    const r = await run("Reading the answers …", () => engine.call<{ message?: string; blocked?: boolean }>("sus_read_reply", [path]));
    if (r) info("Answers", String(r.message));
    load();
  }
  async function needLedgers() {
    if (ledgers.length) return ledgers;
    const l = (await engine.call<{ name: string }[]>("ledgers")).map((x) => x.name);
    setLedgers(l);
    return l;
  }
  async function typeAnswer() {
    if (!current) return toast("Select an entry first");
    const t = await prompt("Answer", `${current.ref} · ${inr(current.amount)} · ${current.narration}\n\nWhat is it (as ${who} told)?`, current.answer ?? "");
    if (!t) return;
    await run("Saving …", () => engine.call("sus_answer", [current.id, t]));
    load();
  }
  async function chooseLedger() {
    if (!current) return toast("Select an entry first");
    const l = await needLedgers();
    const v = await desk.dialog<string>((close) => <LedgerOnly ledgers={l} value={current.ledger ?? ""} close={close} />);
    if (!v) return;
    await run("Saving …", () => engine.call("sus_set_ledger", [current.id, v]));
    load();
  }
  async function explain() {
    if (!selected.length) return toast("Select entries first");
    const note = await prompt("Explained", "Why these are no longer asked (e.g. 'cleared by hand in Tally', 'parked by Mukul Sir'):");
    if (!note) return;
    await run("Saving …", () => engine.call("sus_explain", [selected.map((s) => s.id), note]));
    load();
  }
  async function clear() {
    const ids = (selected.length ? selected : answered).filter((i) => i.status === "ANSWERED" && i.ledger).map((i) => i.id);
    if (!ids.length) return info("Clear", "No answered entry with a ledger is selected.");
    if (!loaded) return info("Clear", `${company.tally_name} is not open in Tally.`);
    if (!(await ask("Clear Suspense", `Post ${ids.length} journal(s) to ${company.tally_name}: party / ledger ↔ Suspense, on the same date as the bank entry?\n(The old entries are not changed.)`))) return;
    const r = await run("Clearing …", () => engine.call<{ cleared: string[]; failed: [string, string][] }>("sus_clear", [ids]));
    if (r) info("Clear Suspense", `Cleared: ${r.cleared.length}` + (r.failed.length ? "\n" + r.failed.map(([a, b]) => `• ${a}: ${b}`).join("\n") : ""));
    load();
  }
  return (
    <>
      <span className="gk-muted">{st.texts.bank?.report}</span>
      <Card title="Balance tie-up">
        <Row>
          <Btn text="Check closing balance with Tally" onClick={tieUp} />
        </Row>
      </Card>
      <Card title={`${st.words.suspense} – list for ${who}`}>
        <Row>
          <Btn text="Read Suspense entries from Tally" kind="primary" onClick={async () => {
            const r = await run("Reading Suspense entries from Tally …", () => engine.call<{ message: string }>("sus_refresh"));
            if (r) toast(r.message);
            load();
          }} />
          <Btn text="Make list (Excel + PDF)" onClick={makeList} />
          <Btn text="Send phone link" onClick={async () => {
            const r = await run("Sending the list to the MV Company app …", () => engine.call<{ url: string; count: number }>("sus_publish"));
            if (r) {
              setLink(r.url);
              try { await navigator.clipboard.writeText(r.url); } catch { /* shown below */ }
              info("Phone link", `${r.count} entries are on the link (copied):\n${r.url}\n\nSend it to ${who} on WhatsApp. The same link works every month.`);
            }
          }} />
          <Btn text="Get phone answers" onClick={async () => {
            const r = await run("Getting answers …", () => engine.call<{ answers: number }>("sus_fetch"));
            if (r) toast(`${r.answers} answer(s) taken`);
            load();
          }} />
          <Btn text="Bring in reply sheet…" onClick={readReply} />
        </Row>
        {link && <Strip level="grey">Phone link: {link}</Strip>}
        <Row>
          <Btn text="Type answer…" onClick={typeAnswer} />
          <Btn text="Choose ledger…" onClick={chooseLedger} />
          <Btn text="Explained…" onClick={explain} />
          <Btn text={`Clear answered (${answered.length})`} kind="good" onClick={clear} />
          <Stretch />
          <Check checked={all} onChange={setAll} label="Show cleared too" />
          <span className="gk-muted">Open: money out {inr(total("OUT"))} · money in {inr(total("IN"))}</span>
        </Row>
        <Table
          cols={SUS_COLS}
          rows={shown}
          sel={sel}
          setSel={setSel}
          tint={(r) => ({ color: st.colours.bg[SUS_COLOUR[r.status] ?? "amber"] })}
          maxHeight="50vh"
        />
      </Card>
    </>
  );
}

function LedgerOnly({ ledgers, value, close }: { ledgers: string[]; value: string; close: (v: string | null) => void }) {
  const [l, setL] = useState(value);
  return (
    <Modal title="Choose ledger" width={560} foot={[<Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="o" text="OK" kind="primary" onClick={() => l && close(l)} />]}>
      <Combo value={l} onChange={setL} items={ledgers} width="100%" placeholder="Type to find the ledger in Tally" />
    </Modal>
  );
}
