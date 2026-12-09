"use client";

// Bank (gk/ui/other_pages.py BankPage, LineDialog; gk/ui/bank_split.py SplitDialog, TdsHelper, GstHelper)
import React, { useEffect, useState } from "react";
import { Btn, Combo, Form, H2, L, Modal, Muted, Num, Page, Row, Select, Stretch, Strip, Table, Text, fmtDate, inr, pickFiles, upload, useDesk, useSelection, type Col, type Row_ } from "../ui";
import { LearntDialog } from "./automation";

const FILTERS = ["To do", "Already in Tally", "Unknown (suspense)", "Posted", "Ignored", "All"];
const MATCH_COLORS: Record<string, string> = { High: "#EAF6EE", Rule: "#E3F2FD", Medium: "#FFF8E1", Manual: "#F3E8FF", "": "#FDECEA" };
const STATEMENTS = ".xls,.xlsx,.csv,.pdf";
const COLS: Col[] = [
  ["date", "Date", 90, "date"],
  ["narration", "Narration", 380, "text"],
  ["debit", "Money out", 110, "money0"],
  ["credit", "Money in", 110, "money0"],
  ["vch_type", "Entry", 75, "text"],
  ["ledger", "Ledger", 230, "text"],
  ["bill_ref", "Against bill", 140, "text"],
  ["confidence", "Match", 70, "text"],
  ["note", "Why", 260, "text"],
  ["status", "Status", 85, "text"],
];

// The PDF password of a bank statement stays in this browser only (never saved in the portal)
const pwKey = (acc: number) => `gk-bank-pw-${acc}`;
const isPwError = (e: string) => /password|encrypt/i.test(e);

interface Bill {
  party: string;
  bill: string;
  expected: number;
}

function LineDialog({ id, close }: { id: number; close: (v: "saved" | "split" | null) => void }) {
  const { engine, run } = useDesk();
  const [d, setD] = useState<{ line: Row_; ledgers: string[]; bills: Bill[] } | null>(null);
  const [vt, setVt] = useState("Receipt");
  const [led, setLed] = useState("");
  const [bill, setBill] = useState("");
  const [note, setNote] = useState("");
  const [rule, setRule] = useState("");
  useEffect(() => {
    engine.call<{ line: Row_; ledgers: string[]; bills: Bill[] }>("webui.line_form", [id]).then((x) => {
      setD(x);
      const ln = x.line;
      setVt(String(ln.vch_type || (ln.credit ? "Receipt" : "Payment")));
      setLed(String(ln.ledger ?? ""));
      setBill(String(ln.bill_ref ?? ""));
      setNote(String(ln.note ?? ""));
    });
  }, [engine, id]);
  if (!d) return null;
  const ln = d.line;
  const bs = d.bills.filter((b) => b.party === led);
  async function save() {
    const ok = await run("Saving …", () => engine.call("webui.line_save", [id, { vch_type: vt, ledger: led, bill_ref: bill, note }, rule]).then(() => true));
    if (ok) close("saved");
  }
  return (
    <Modal
      title="Bank line - choose the Tally entry"
      width={760}
      foot={[<Btn key="s" text="Split into several ledgers… (TDS, GST challan)" onClick={() => close("split")} />, <Stretch key="x" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="v" text="Save" kind="primary" onClick={save} />]}
    >
      <H2>{`${fmtDate(ln.date)}   ${ln.credit ? "Money IN" : "Money OUT"}   ₹ ${inr(ln.credit || ln.debit)}`}</H2>
      <Muted>{String(ln.narration ?? "")}</Muted>
      <Form
        rows={[
          ["Voucher type", <Select key="v" value={vt} onChange={setVt} options={["Receipt", "Payment", "Contra", "Journal"]} />],
          ["Ledger", <Combo key="l" value={led} onChange={setLed} items={d.ledgers} width="100%" />],
          ["Against bill(s)", <Text key="b" value={bill} onChange={setBill} placeholder="bill no(s) separated by ;  - blank = On Account" width="100%" />],
          ["", <Muted key="h">{bs.length ? "Open bills: " + bs.slice(0, 12).map((b) => `${b.bill} (net ${inr(b.expected)})`).join(", ") : "No open bills found for this ledger."}</Muted>],
          ["Note", <Text key="n" value={note} onChange={setNote} width="100%" />],
          ["Make a rule", <Text key="r" value={rule} onChange={setRule} placeholder="optional: word in the narration to remember this ledger next time" width="100%" />],
        ]}
      />
    </Modal>
  );
}

interface Split {
  side: string;
  ledger: string;
  amount: number;
  bill_ref?: string;
}
interface SplitForm {
  line: Row_;
  money_in: boolean;
  amount: number;
  bank_ledger: string;
  splits: Split[];
  ledgers: string[];
  presets: { label: string; rate: number; ledger: string }[];
  rounding: string;
  gst_heads: string[];
}

function TdsHelper({ f, close }: { f: SplitForm; close: (v: Split[] | null) => void }) {
  const { engine } = useDesk();
  const [party, setParty] = useState(String(f.line.ledger ?? ""));
  const [preset, setPreset] = useState(f.presets[0]?.label ?? "");
  const [led, setLed] = useState(f.presets[0]?.ledger ?? "");
  const [rate, setRate] = useState(f.presets[0]?.rate ?? 10);
  const GSTS = ["No GST on the bill", "GST 18% on the bill", "GST 12% on the bill", "GST 5% on the bill"];
  const [gst, setGst] = useState(GSTS[f.money_in ? 1 : 0]);
  const [bill, setBill] = useState("");
  const [res, setRes] = useState<{ splits: Split[] | null; text: string }>({ splits: null, text: "" });
  useEffect(() => {
    const p = f.presets.find((x) => x.label === preset);
    if (p) {
      setRate(p.rate);
      setLed(p.ledger);
    }
  }, [preset, f.presets]);
  useEffect(() => {
    const pct = [0, 18, 12, 5][GSTS.indexOf(gst)];
    engine.call<{ splits: Split[] | null; text: string }>("webui.tds_split", [f.line.id, party, led, rate, bill.trim(), pct]).then(setRes, () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [party, led, rate, gst, bill]);
  return (
    <Modal title="TDS deducted" width={640} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="u" text="Use these lines" kind="primary" onClick={() => res.splits && close(res.splits)} />]}>
      <H2>{f.money_in ? "Customer paid us after cutting TDS" : "We paid after cutting TDS"}</H2>
      <Muted>{`Bank amount (net): ₹ ${inr(f.amount)}`}</Muted>
      <Form
        rows={[
          ["Party", <Combo key="p" value={party} onChange={setParty} items={f.ledgers} width="100%" />],
          ["Type of TDS", <Select key="t" value={preset} onChange={setPreset} options={f.presets.map((p) => p.label)} width="100%" />],
          ["TDS ledger", <Combo key="l" value={led} onChange={setLed} items={f.ledgers} width="100%" />],
          ["TDS rate", <React.Fragment key="r"><Num value={rate} onChange={setRate} width={110} min={0.01} max={99} /> %</React.Fragment>],
          ["GST", <Select key="g" value={gst} onChange={setGst} options={GSTS} />],
          ["Against bill", <Text key="b" value={bill} onChange={setBill} placeholder="bill no (optional) - blank = On Account" width="100%" />],
        ]}
      />
      <Muted>{`TDS is cut on the value before GST. TDS is rounded to the rupee (Rules → TDS.ROUNDING = ${f.rounding}).`}</Muted>
      <div>{res.text}</div>
    </Modal>
  );
}

function GstHelper({ heads, close }: { heads: string[]; close: (v: Record<string, number> | null) => void }) {
  const [v, setV] = useState<Record<string, number>>(Object.fromEntries(heads.map((h) => [h, 0])));
  return (
    <Modal title="GST challan" width={480} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="u" text="Use these lines" kind="primary" onClick={() => close(v)} />]}>
      <H2>Amounts paid in this challan (cash ledger)</H2>
      <Form rows={heads.map((h) => [h, <Num key={h} value={v[h]} onChange={(x) => setV((o) => ({ ...o, [h]: x }))} width={160} min={0} />])} />
      <Muted>Ledgers are set in Settings (&quot;Ledger GST Pay …&quot;). RCM IGST is paid in cash only.</Muted>
    </Modal>
  );
}

function SplitDialog({ id, close }: { id: number; close: (v: boolean | null) => void }) {
  const { engine, info, dialog } = useDesk();
  const [f, setF] = useState<SplitForm | null>(null);
  const [rows, setRows] = useState<Split[]>([]);
  const [cur, setCur] = useState(0);
  const [st, setSt] = useState<{ text: string; level: "red" | "amber" | "green"; diff: number }>({ text: "", level: "green", diff: 0 });
  useEffect(() => {
    engine.call<SplitForm>("webui.split_form", [id]).then((x) => {
      setF(x);
      setRows(x.splits.length ? x.splits : [{ side: x.money_in ? "Cr" : "Dr", ledger: String(x.line.ledger ?? ""), amount: x.amount, bill_ref: "" }]);
    });
  }, [engine, id]);
  const key = JSON.stringify(rows);
  useEffect(() => {
    if (f) engine.call<typeof st>("webui.split_status", [id, JSON.parse(key)]).then(setSt, () => undefined);
  }, [key, f, engine, id]);
  if (!f) return null;
  const upd = (i: number, k: keyof Split, v: string | number) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  async function tdsHelp() {
    const sp = await dialog<Split[]>((c) => <TdsHelper f={f!} close={c} />);
    if (sp) setRows(sp);
  }
  async function gstHelp() {
    if (f!.money_in) return info("GST challan", "A GST challan is money OUT. This line is money IN.");
    const a = await dialog<Record<string, number>>((c) => <GstHelper heads={f!.gst_heads} close={c} />);
    if (!a) return;
    try {
      setRows(await engine.call<Split[]>("webui.gst_split", [a]));
    } catch (e) {
      await info("GST challan", String((e as Error).message ?? e));
    }
  }
  async function save() {
    try {
      const err = await engine.call<string[]>("webui.save_splits", [id, rows.map((r) => ({ ...r, amount: Math.round(r.amount * 100) / 100, bill_ref: (r.bill_ref ?? "").trim() }))]);
      if (err.length) await info("Saved - not ready yet", "The split is saved but cannot be posted until this is fixed:\n\n• " + err.join("\n• "));
      close(true);
    } catch (e) {
      await info("Split", String((e as Error).message ?? e));
    }
  }
  async function removeSplit() {
    await engine.call("webui.save_splits", [id, []]);
    close(true);
  }
  const ln = f.line;
  return (
    <Modal
      title="Split this bank line into several ledgers"
      width={980}
      foot={[<Btn key="r" text="Remove split (back to one ledger)" kind="danger" onClick={removeSplit} />, <Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="v" text="Save split" kind="good" onClick={save} />]}
    >
      <H2>{`${fmtDate(ln.date)}   ${f.money_in ? "Money IN" : "Money OUT"}   ₹ ${inr(f.amount)}`}</H2>
      <Muted>{String(ln.narration ?? "")}</Muted>
      <Muted>{`Bank ledger '${f.bank_ledger}' is ${f.money_in ? "debited" : "credited"} automatically. Enter the other side below: ${f.money_in ? "Cr total − Dr total" : "Dr total − Cr total"} must equal the bank amount.`}</Muted>
      <Row>
        <Btn text="TDS deducted…" kind="primary" onClick={tdsHelp} tip="Party + TDS ledger + rate: works out the gross amount and the TDS" />
        <Btn text="GST challan…" onClick={gstHelp} tip="IGST / CGST / SGST / RCM / interest / late fee" />
        <Btn text="+ Add line" onClick={() => setRows((rs) => [...rs, { side: f.money_in ? "Cr" : "Dr", ledger: "", amount: Math.max(0, Math.round(st.diff * 100) / 100), bill_ref: "" }])} />
        <Btn text="Remove line" kind="danger" onClick={() => setRows((rs) => rs.filter((_, j) => j !== (cur < rs.length ? cur : rs.length - 1)))} />
      </Row>
      <div className="gk-tablewrap" style={{ maxHeight: 320 }}>
        <table className="gk-table">
          <thead>
            <tr>
              <th style={{ width: 90 }}>Dr / Cr</th>
              <th>Ledger</th>
              <th style={{ width: 170 }}>Amount ₹</th>
              <th style={{ width: 210 }}>Against bill(s)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={cur === i ? "sel" : ""} onClick={() => setCur(i)}>
                <td><Select value={r.side} onChange={(v) => upd(i, "side", v)} options={["Dr", "Cr"]} /></td>
                <td><Combo value={r.ledger} onChange={(v) => upd(i, "ledger", v)} items={f.ledgers} width="100%" /></td>
                <td><Num value={r.amount} onChange={(v) => upd(i, "amount", v)} width={160} min={0} /></td>
                <td><Text value={r.bill_ref ?? ""} onChange={(v) => upd(i, "bill_ref", v)} placeholder="bill no(s); blank = On Account" width="100%" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Strip level={st.level}>{st.text}</Strip>
    </Modal>
  );
}

export function BankPage() {
  const { engine, run, info, ask, results, dialog, prompt, pending } = useDesk();
  const [accs, setAccs] = useState<{ id: number; label: string }[]>([]);
  const [acc, setAcc] = useState<number | null>(null);
  const [flt, setFlt] = useState("To do");
  const [data, setData] = useState<{ rows: Row_[]; summary: string }>({ rows: [], summary: "" });
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  const s = useSelection(data.rows);

  useEffect(() => {
    engine.call<{ id: number; label: string }[]>("webui.bank_accounts").then((a) => {
      setAccs(a);
      setAcc((c) => c ?? a[0]?.id ?? null);
      const then = pending.current;
      pending.current = null;
      if (then === "import" && a[0]) importFile(a[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);
  useEffect(() => {
    if (acc !== null) engine.call<typeof data>("webui.bank_lines", [acc, flt]).then(setData, (e) => info("Problem", String(e?.message ?? e)));
  }, [engine, acc, flt, n, info]);

  // a statement (or old statement) with its password asked when the PDF is locked
  async function withStatement<T>(title: string, accId: number, fn: (path: string, pw: string) => Promise<T>) {
    const [file] = await pickFiles(STATEMENTS);
    if (!file) return undefined;
    const path = await upload(engine, "bank_files", file);
    let pw = localStorage.getItem(pwKey(accId)) ?? "";
    for (let i = 0; i < 3; i++) {
      let failed = "";
      const r = await run(title, () => fn(path, pw), { onFail: (e) => (isPwError(e) ? ((failed = e), true) : false) });
      if (!failed) return r;
      const p = await prompt("PDF password", "This statement is locked. Type its password (HDFC = Customer ID).\nIt is kept only in this browser on this computer.", "", { password: true });
      if (p === null) return undefined;
      pw = p;
      localStorage.setItem(pwKey(accId), pw);
    }
    return undefined;
  }

  async function importFile(a = acc) {
    if (a === null) return info("Bank account", "Add the bank account in Masters → Bank accounts first.");
    const r = await withStatement("Reading the statement …", a, (path, pw) => engine.call<[number, number]>("webui.import_statement", [a, path, pw]));
    if (r) {
      await info("Statement read", `${r[0]} lines read, ${r[1]} new (lines already imported are skipped).`);
      reload();
    }
  }
  async function refreshTally() {
    const m = await run("Reading Tally …", () => engine.call<string>("webui.refresh_tally_bank"));
    if (m) await info("Done", m);
    reload();
  }
  async function resuggest() {
    const ids = s.selected.filter((r) => r.status !== "POSTED").map((r) => r.id);
    await engine.call("services.suggest_bank", [ids.length ? ids : null]);
    reload();
  }
  async function checkTally() {
    const r = await run("Reading Tally …", () => engine.call<{ checked: number; found: number }>("services.check_bank_in_tally", [acc]));
    if (r) await info("Checked with Tally", `${r.checked} line(s) checked. ${r.found} line(s) are ALREADY in Tally - they are marked 'Already in Tally' and will never be posted again (see Show → Already in Tally).`);
    reload();
  }
  async function splitLine(r?: Row_ | null) {
    r = r ?? s.current;
    if (!r) return info("Split", "Select a bank line first.");
    if (r.status === "POSTED") return info("Split", "This line is already posted.");
    if (await dialog<boolean>((c) => <SplitDialog id={Number(r!.id)} close={c} />)) reload();
  }
  async function edit(r?: Row_ | null) {
    r = r ?? s.current;
    if (!r || r.status === "POSTED") return;
    if (r.splits_json) return splitLine(r);
    const v = await dialog<"saved" | "split">((c) => <LineDialog id={Number(r!.id)} close={c} />);
    if (v === "saved") reload();
    else if (v === "split") await splitLine(r);
  }
  async function ignore() {
    await engine.call("webui.bank_ignore", [s.selected.map((r) => r.id)]);
    reload();
  }
  async function unignore() {
    const ids: unknown[] = [];
    for (const r of s.selected) {
      if (r.status === "IN_TALLY" && !(await ask("Already in Tally", `${r.note}\n\nMove this line back to 'to do'? Do this only if you are sure the Tally entry is a DIFFERENT one - otherwise the bank will be entered twice.`))) continue;
      ids.push(r.id);
    }
    await engine.call("webui.bank_unignore", [ids]);
    reload();
  }
  async function unknown() {
    const k = await engine.call<number>("webui.bank_unknown", [s.selected.map((r) => r.id)]);
    if (k) {
      await info("Suspense", `${k} line(s) moved to Suspense (not posted). Mark them 'Ask client' there.`);
      reload();
    }
  }
  async function postGreen() {
    const g = await engine.call<{ n: number; total: number; test: boolean }>("webui.green_summary", [acc]);
    if (!g.n) return info("Post all green", "No green lines in this account.");
    if (!(await ask("Post all green", `Post ${g.n} green line(s), total ₹ ${inr(g.total)}, to Tally?` + (g.test ? "\n\nTEST COPY" : "")))) return;
    const res = await run("Posting …", () => engine.call<[boolean, string][]>("webui.post_green", [acc]));
    if (res) await results("Bank posting", res);
    reload();
  }
  async function learn() {
    if (!(await ask("Learn from Tally", "Read 2 years of bank entries from Tally? (takes a few minutes, nothing is changed in Tally)"))) return;
    const r = await run("Reading Tally …", () => engine.call<Record<string, number>>("services.fill_memory"));
    if (r) {
      await info("Learnt", `${r.vouchers} bank entries, ${r.ledgers} ledgers, ${r.narrations} narrations from Tally; ${r.desk_lines} lines posted from the Desk.`);
      await resuggest();
    }
  }
  async function replay() {
    if (acc === null) return;
    const r = await withStatement("Testing …", acc, (path, pw) => engine.call<Record<string, number>>("webui.replay_statement", [acc, path, pw]));
    if (r) {
      const k = r.right + r.wrong + r.unknown;
      await info("Test on an old statement", `Of ${k} lines found in Tally: ${r.right} right, ${r.wrong} wrong, ${r.unknown} left for staff.\n${r.unmatched} line(s) not found in Tally (not posted yet?).`);
    }
  }
  async function post() {
    const rows = s.selected.filter((r) => (r.status === "NEW" || r.status === "SUGGESTED") && r.ledger);
    if (!rows.length) return info("Select lines", "Select lines that have a ledger.");
    if (!(await ask("Post", `Post ${rows.length} bank line(s) to Tally?`))) return;
    const res = await run("Posting …", () => engine.call<[boolean, string][]>("webui.post_bank_lines", [rows.map((r) => r.id)]));
    if (res) await results("Bank posting", res);
    reload();
  }
  function tint(d: Row_) {
    // whole-row colours as in the desktop: Match column by confidence; Status / Ledger by state
    if (d.status === "IN_TALLY") return { color: "#E5E7EB", col: 5 };
    if ((d._split_err as string[])?.length) return { color: "#FDECEA", col: 7 };
    if (d.status === "POSTED") return { color: "#EAF6EE", col: 9 };
    return { color: MATCH_COLORS[String(d.confidence ?? "")] ?? "#FFFFFF", col: 7 };
  }
  return (
    <Page title="Bank" subtitle="Import the statement (Excel, CSV or PDF). Every line gets a suggested Tally entry - receipts are matched to open bills. Check and post.">
      <Row>
        <L>Account</L>
        <Select value={String(acc ?? "")} onChange={(v) => setAcc(Number(v))} options={accs.map((a) => String(a.id))} labels={Object.fromEntries(accs.map((a) => [String(a.id), a.label]))} width={320} />
        <Btn text="Import statement…" kind="primary" onClick={() => importFile()} />
        <Btn text="Refresh bills & ledgers from Tally" onClick={refreshTally} tip="Reads Bills Receivable and the ledger list from Tally" />
        <Btn text="Suggest again" onClick={resuggest} />
        <Btn text="Check with Tally (already entered?)" onClick={checkTally} />
        <Stretch />
        <L>Show</L>
        <Select value={flt} onChange={setFlt} options={FILTERS} />
      </Row>
      <Row>
        <Btn text="Learn from Tally (2 years)" onClick={learn} tip="Reads 2 years of bank entries from Tally so most lines come pre-filled" />
        <Btn text="What the Desk has learnt…" onClick={() => dialog((c) => <LearntDialog close={c} />)} />
        <Btn text="Test on an old statement…" onClick={replay} tip="Shows how many lines the Desk would get right on a statement already in Tally" />
      </Row>
      <Table cols={COLS} rows={data.rows} sel={s.sel} setSel={s.setSel} onDouble={edit} tint={tint} maxHeight="56vh" />
      <Row>
        <Btn text="Change entry…" onClick={() => edit()} />
        <Btn text="Split…" onClick={() => splitLine()} tip="One bank line to several ledgers: TDS deducted, GST challan, etc." />
        <Btn text="Ignore" kind="danger" onClick={ignore} />
        <Btn text="Back to to-do" onClick={unignore} />
        <Btn text="Unknown → Suspense" onClick={unknown} tip="Nobody knows what it is: kept in the Desk (not posted) and listed in Suspense" />
        <Stretch />
        <Muted>{data.summary}</Muted>
        <Btn text="Post all green" onClick={postGreen} tip="Posts every line the Desk is sure about (green) - after you have looked" />
        <Btn text="Post selected to Tally" kind="good" onClick={post} />
      </Row>
    </Page>
  );
}
