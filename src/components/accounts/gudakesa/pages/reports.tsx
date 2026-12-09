"use client";

// Purchases & RCM, GST working, TDS working, MIS (gk/ui/other_pages.py)
import React, { useEffect, useState } from "react";
import {
  ACCENT2,
  BAD,
  BarChart,
  Btn,
  Card,
  Check,
  Combo,
  DateIn,
  Form,
  H2,
  L,
  Modal,
  Muted,
  Num,
  Page,
  Row,
  Select,
  Stat,
  Stretch,

  Table,
  Tabs,
  Text,
  Area,
  WARN,
  downloadFile,
  inr,
  openFile,
  pickFiles,
  upload,
  useDesk,
  useSelection,
  type Col,
  type Row_,
} from "../ui";

// ─── period bar ─────────────────────────────────────────────────────────────
type Periods = { last_month: [string, string]; last_q: [string, string]; fy: [string, string] };
function usePeriod(start: keyof Periods) {
  const { engine } = useDesk();
  const [p, setP] = useState<Periods | null>(null);
  const [d1, setD1] = useState<string | null>(null);
  const [d2, setD2] = useState<string | null>(null);
  useEffect(() => {
    engine.call<Periods>("webui.periods").then((x) => {
      setP(x);
      setD1(x[start][0]);
      setD2(x[start][1]);
    });
  }, [engine, start]);
  const use = (k: keyof Periods) => {
    if (!p) return;
    setD1(p[k][0]);
    setD2(p[k][1]);
  };
  const bar = (quarter = true) => (
    <>
      <L>From</L>
      <DateIn value={d1} onChange={setD1} />
      <L>To</L>
      <DateIn value={d2} onChange={setD2} />
      <Btn text="Last month" onClick={() => use("last_month")} />
      {quarter && <Btn text="Last quarter" onClick={() => use("last_q")} />}
      <Btn text="This FY" onClick={() => use("fy")} />
    </>
  );
  return { d1, d2, bar };
}

// ─── Purchases ──────────────────────────────────────────────────────────────
interface PForm {
  p: Row_;
  vendors: string[];
  customers: string[];
  sales: string[];
}
function PurchaseDialog({ f, close }: { f: PForm; close: (v: boolean | null) => void }) {
  const { engine, info } = useDesk();
  const p = f.p;
  const str = (k: string) => (p[k] === null || p[k] === undefined ? "" : String(p[k]));
  const [v, setV] = useState({ vendor: str("vendor"), inv_no: str("inv_no"), currency: str("currency") || "USD", end_customer: str("end_customer"), customer_ledger: str("customer_ledger"), sale_invoice_no: str("sale_invoice_no"), po_no: str("po_no"), description: str("description") });
  const [date, setDate] = useState<string | null>((p.inv_date as string) || null);
  const [fx, setFx] = useState(Number(p.fx_amount ?? 0));
  const [rate, setRate] = useState(Number(p.rate ?? 0));
  const [rcm, setRcm] = useState(p.rcm === undefined || p.rcm === null ? true : !!Number(p.rcm));
  const [igst, setIgst] = useState(Number(p.igst_rate ?? 18));
  const set = (k: string) => (x: string) => setV((o) => ({ ...o, [k]: x }));
  const val = Math.round(fx * rate * 100) / 100;
  const tax = Math.round(val * igst) / 100;
  async function save() {
    try {
      await engine.call("webui.purchase_save", [{ ...p, ...v, inv_no: v.inv_no.trim(), inv_date: date, fx_amount: fx, rate: rate || null, rcm: rcm ? 1 : 0, igst_rate: igst, end_customer: v.end_customer.trim(), po_no: v.po_no.trim(), description: v.description.trim() }]);
      close(true);
    } catch (e) {
      await info("Not saved", String((e as Error).message ?? e));
    }
  }
  return (
    <Modal
      title={`Purchase ${str("inv_no")}`}
      width={780}
      foot={[p.file ? <Btn key="o" text="Open vendor PDF" onClick={() => openFile(engine, String(p.file))} /> : null, <Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="v" text="Save" kind="primary" onClick={save} />]}
    >
      {p.remarks ? <div style={{ color: BAD, fontWeight: 600 }}>{"⚠ " + String(p.remarks)}</div> : null}
      <Form
        rows={[
          ["Vendor (Tally ledger)", <Combo key="v" value={v.vendor} onChange={set("vendor")} items={f.vendors} width="100%" />],
          ["Vendor invoice no", <Text key="i" value={v.inv_no} onChange={set("inv_no")} width="100%" />],
          ["Invoice date", <DateIn key="d" value={date} onChange={setDate} />],
          ["Currency / amount", <React.Fragment key="c"><Select value={v.currency} onChange={set("currency")} options={["USD", "AUD", "EUR", "GBP", "INR"]} /><Num value={fx} onChange={setFx} width={170} min={0} /></React.Fragment>],
          ["Exchange rate (₹ per unit)", <Num key="r" value={rate} onChange={setRate} width={140} step={0.0001} min={0} max={1000} />],
          ["Value in ₹", <H2 key="x" style={{ margin: 0 }}>{`₹ ${inr(val)}   (RCM IGST ₹ ${inr(tax)})`}</H2>],
          ["", <Check key="rc" checked={rcm} onChange={setRcm} label="Import of service - pay IGST under reverse charge" />],
          ["IGST rate %", <Num key="g" value={igst} onChange={setIgst} width={100} min={0} max={28} />],
          ["End customer (on invoice)", <Text key="e" value={v.end_customer} onChange={set("end_customer")} width="100%" />],
          ["Our customer ledger", <Combo key="cl" value={v.customer_ledger} onChange={set("customer_ledger")} items={f.customers} width="100%" />],
          ["Our sale invoice (for margin)", <Combo key="si" value={v.sale_invoice_no} onChange={set("sale_invoice_no")} items={f.sales} width="100%" />],
          ["PO on vendor invoice", <Text key="po" value={v.po_no} onChange={set("po_no")} width="100%" />],
          ["Products / sites", <Area key="ds" value={v.description} onChange={set("description")} rows={3} style={{ width: "100%" }} />],
        ]}
      />
    </Modal>
  );
}

const P_COLS: Col[] = [
  ["status", "Status", 80, "text"],
  ["inv_date", "Date", 90, "date"],
  ["vendor", "Vendor", 150, "text"],
  ["inv_no", "Invoice", 140, "text"],
  ["currency", "Cur", 45, "text"],
  ["fx_amount", "Amount", 110, "money"],
  ["rate", "Rate", 70, "num"],
  ["inr_amount", "₹ value", 120, "money"],
  ["rcm_tax", "RCM IGST", 100, "money"],
  ["end_customer", "End customer", 180, "text"],
  ["sale_invoice_no", "Our sale", 120, "text"],
  ["margin", "Margin", 110, "money"],
  ["remarks", "Remarks", 300, "text"],
];

export function PurchasesPage() {
  const { engine, run, results, ask, dialog, pending } = useDesk();
  const [rows, setRows] = useState<Row_[]>([]);
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  const s = useSelection(rows);
  useEffect(() => {
    engine.call<Row_[]>("webui.purchases").then(setRows);
  }, [engine, n]);
  useEffect(() => {
    if (pending.current === "import") {
      pending.current = null;
      importPdf();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function importPdf() {
    const files = await pickFiles(".pdf", true);
    if (!files.length) return;
    const res = await run("Reading invoices …", async () => {
      const paths: string[] = [];
      for (const f of files) paths.push(await upload(engine, "purchases", f));
      return engine.call<[boolean, string][]>("webui.read_purchase_pdfs", [paths]);
    });
    if (res) await results("Invoices read", res);
    reload();
  }
  async function open(id: number | null) {
    const f = await engine.call<PForm>("webui.purchase_form", [id]);
    if (await dialog<boolean>((c) => <PurchaseDialog f={f} close={c} />)) reload();
  }
  async function edit(r?: Row_ | null) {
    r = r ?? s.current;
    if (r && r.status !== "POSTED") await open(Number(r.id));
  }
  async function remove() {
    const ids = s.selected.filter((r) => r.status !== "POSTED").map((r) => r.id);
    if (ids.length && (await ask("Delete", `Delete ${ids.length} draft purchase(s)?`))) {
      await engine.call("webui.purchase_delete", [ids]);
      reload();
    }
  }
  async function post() {
    const ids = s.selected.filter((r) => r.status === "DRAFT").map((r) => r.id);
    if (!ids.length) return;
    let out = await run("Posting purchases …", () => engine.call<[boolean | null, string][]>("webui.post_purchases", [ids, false]));
    if (!out) return;
    const missing = out.filter(([ok]) => ok === null).map(([, m]) => m);
    if (missing.length && (await ask("Ledgers missing in Tally", missing.join("\n") + "\n\nCreate these ledgers in Tally now and post?"))) {
      out = await run("Creating ledgers and posting …", () => engine.call<[boolean | null, string][]>("webui.post_purchases", [ids, true]));
      if (!out) return;
    }
    await results("Purchase posting", out.map(([ok, m]) => [!!ok, m] as [boolean, string]));
    reload();
  }
  return (
    <Page title="Purchases & RCM" subtitle="Drop in the Atlassian / Figma invoice PDF, add the exchange rate, post. Tally gets the purchase and the reverse-charge IGST entry.">
      <Row>
        <Btn text="Read invoice PDF(s)…" kind="primary" onClick={importPdf} />
        <Btn text="+ Manual entry" onClick={() => open(null)} />
        <Btn text="Edit" onClick={() => edit()} />
        <Btn text="Delete" kind="danger" onClick={remove} />
        <Stretch />
        <Btn text="Post selected to Tally" kind="good" onClick={post} />
      </Row>
      <Table cols={P_COLS} rows={rows} sel={s.sel} setSel={s.setSel} onDouble={edit} tint={(d) => ({ color: d.status === "POSTED" ? "#EAF6EE" : d.remarks ? "#FDECEA" : "#FFF8E1", col: 0 })} maxHeight="70vh" />
    </Page>
  );
}

// ─── GST ────────────────────────────────────────────────────────────────────
const F2B = ["All", "Not in books - enter in Tally", "In books, not in 2B", "Value difference", "Matched", "ITC not available"];
const G_COLS: Col[] = [
  ["status", "Result", 230, "text"],
  ["date", "Bill date", 90, "date"],
  ["supplier", "Supplier", 230, "text"],
  ["gstin", "GSTIN", 140, "text"],
  ["inv_no", "Bill no (2B)", 120, "text"],
  ["book_inv", "Bill no (books)", 120, "text"],
  ["taxable", "Value", 110, "money"],
  ["b2b_tax", "Tax in 2B", 100, "money"],
  ["book_tax", "Tax in books", 100, "money"],
  ["diff", "Difference", 100, "money"],
  ["ledger", "Expense ledger", 200, "text"],
  ["party_ledger", "Supplier ledger", 200, "text"],
  ["done", "Entered", 80, "text"],
];
type Card_ = [string, string];

function InputsDialog({ names, current, close }: { names: string[]; current: Record<string, string>; close: (v: Record<string, string> | null) => void }) {
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(["IGST", "CGST", "SGST"].map((h) => [h, names.includes(current[h]) ? current[h] : names[0]])));
  return (
    <Modal title="Input tax ledgers (from Tally)" width={560} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="u" text="Use" kind="primary" onClick={() => close(v)} />]}>
      <Form rows={["IGST", "CGST", "SGST"].map((h) => [`Input ${h}`, <Select key={h} value={v[h]} onChange={(x) => setV((o) => ({ ...o, [h]: x }))} options={names} width="100%" />])} />
    </Modal>
  );
}

function LedgerChoice({ exp, sup, n, first, close }: { exp: string[]; sup: string[]; n: number; first: Row_; close: (v: [string, string] | null) => void }) {
  const [led, setLed] = useState(String(first.ledger ?? ""));
  const [par, setPar] = useState(String(first.party_ledger ?? ""));
  return (
    <Modal title="Ledgers for the selected bills" width={640} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="u" text="Use" kind="primary" onClick={() => close([led, par])} />]}>
      <Form
        rows={[
          [`Expense / purchase ledger (${n} bill(s))`, <Combo key="l" value={led} onChange={setLed} items={exp} width="100%" />],
          ["Supplier ledger (blank = found by GSTIN / name in 2B)", <Combo key="p" value={par} onChange={setPar} items={sup} width="100%" />],
        ]}
      />
    </Modal>
  );
}

export function GstPage() {
  const { engine, run, info, ask, results, dialog } = useDesk();
  const per = usePeriod("last_q");
  const [cards, setCards] = useState<Card_[]>([["-", ""], ["-", ""], ["-", ""], ["-", ""], ["-", ""], ["-", ""]]);
  const [issues, setIssues] = useState<Row_[]>([]);
  const [path, setPath] = useState("");
  const [f2b, setF2b] = useState("All");
  const [b2, setB2] = useState<{ rows: Row_[]; summary: string; path: string }>({ rows: [], summary: "", path: "" });
  const [inp, setInp] = useState<{ text: string; ok: boolean; current: Record<string, string>; names: string[] } | null>(null);
  const [mk, setMk] = useState(false);
  const [n, setN] = useState(0);
  const s = useSelection(b2.rows);
  useEffect(() => {
    engine.call<typeof b2>("webui.gst2b", [f2b]).then(setB2);
    engine.call<typeof inp>("webui.gst_inputs").then(setInp);
  }, [engine, f2b, n]);
  const reload = () => setN((x) => x + 1);
  const m = (v: number) => inr(v).split(".")[0];

  async function prepare() {
    const r = await run("Reading Tally …", () => engine.call<{ path: string; issues: Row_[]; s: Record<string, number & Record<string, number>> }>("webui.run_gst", [per.d1, per.d2]));
    if (!r) return;
    const x = r.s;
    const cash = Object.values(x.cash as Record<string, number>).reduce((a, b) => a + b, 0) + x.cash_rcm;
    setCards([
      [m(x.taxable), ""],
      [m(x.igst + x.cgst + x.sgst), `IGST ${inr(x.igst)} | CGST ${inr(x.cgst)} | SGST ${inr(x.sgst)}`],
      [m(x.zero), ""],
      [m(x.rcm_tax), `on ₹ ${inr(x.rcm_value)}`],
      [m(x.itc_igst + x.itc_cgst + x.itc_sgst + x.rcm_tax), ""],
      [m(cash), "incl. RCM, which cannot be paid from credit"],
    ]);
    setIssues(r.issues);
    setPath(r.path);
  }
  async function guide(why = "") {
    const g = await engine.call<{ url: string; text: string }>("webui.guide_2b", [why]);
    if (await ask("GSTR-2B", g.text)) window.open(g.url, "_blank");
  }
  async function done2b(r: { path: string; text: string } | undefined) {
    if (!r) return;
    setF2b("All");
    reload();
    await info("GSTR-2B", r.text);
  }
  async function mvc2b() {
    let fail = "";
    const r = await run("Getting GSTR-2B from the MV Company app …", () => engine.call<{ path: string; text: string }>("webui.run_2b_mvc", [per.d1, per.d2]), { onFail: (e) => ((fail = e), true) });
    if (fail) return guide(fail);
    await done2b(r);
  }
  async function file2b() {
    const files = await pickFiles(".json,.xlsx", true);
    if (!files.length) return;
    const r = await run("Reading Tally …", async () => {
      const paths: string[] = [];
      for (const f of files) paths.push(await upload(engine, "gst2b", f));
      return engine.call<{ path: string; text: string }>("webui.run_2b_files", [per.d1, per.d2, paths]);
    });
    await done2b(r);
  }
  async function chooseInputs() {
    if (!inp?.names.length) return info("Input ledgers", "No ledger list from Tally yet: Bank → 'Refresh bills & ledgers from Tally'.");
    const v = await dialog<Record<string, string>>((c) => <InputsDialog names={inp.names} current={inp.current} close={c} />);
    if (v) {
      await engine.call("webui.set_inputs", [v]);
      reload();
    }
  }
  const pick2b = () => s.selected.filter((r) => String(r.status).startsWith("IN 2B") && !r.posted);
  async function choose2b() {
    const rows = pick2b();
    if (!rows.length) return info("Choose ledger", "Select bills shown as 'IN 2B, NOT IN BOOKS' first.");
    const c = await engine.call<{ expense: string[]; suppliers: string[] }>("webui.ledger_choices_2b");
    const v = await dialog<[string, string]>((cl) => <LedgerChoice exp={c.expense} sup={c.suppliers} n={rows.length} first={rows[0]} close={cl} />);
    if (v) {
      await engine.call("webui.set_2b_ledger", [rows.map((r) => r.id), v[0], v[1]]);
      reload();
    }
  }
  async function post2b() {
    const rows = pick2b();
    if (!rows.length) return info("Enter in Tally", "Select bills shown as 'IN 2B, NOT IN BOOKS' (not yet entered).");
    const c = await engine.call<{ voucher: string; test: boolean }>("webui.ledger_choices_2b");
    const tot = rows.reduce((a, r) => a + Number(r.taxable) + Number(r.igst) + Number(r.cgst) + Number(r.sgst), 0);
    if (!(await ask("Enter in Tally", `Enter ${rows.length} supplier bill(s), total ₹ ${inr(tot)}, in Tally as ${c.voucher} entries?` + (c.test ? "\n\nTEST COPY" : "")))) return;
    const res = await run("Entering in Tally …", () => engine.call<[boolean, string][]>("webui.post_2b", [rows.map((r) => r.id), mk]));
    if (res) await results("GSTR-2B bills", res);
    reload();
  }
  const titles = ["Taxable outward (3.1a)", "Output tax", "SEZ / export (3.1b)", "RCM IGST (3.1d)", "ITC available", "Cash to pay"];
  const col: Record<string, string> = { MATCHED: "#EAF6EE", "VALUE DIFFERENCE": "#FFF8E1" };
  return (
    <Page title="GST working" subtitle="Reads the period from Tally and prepares GSTR-1 tables, the GSTR-3B summary (incl. RCM) and a list of problems to fix before filing.">
      <Row>
        {per.bar()}
        <Stretch />
        <Btn text="Prepare GST working" kind="primary" onClick={prepare} />
        <Btn text="Match with GSTR-2B…" onClick={file2b} tip="Purchases vs the 2B file from the portal, 3B with ITC from matched bills only" />
      </Row>
      <div className="gk-row" style={{ alignItems: "stretch" }}>
        {titles.map((t, i) => (
          <Stat key={t} title={t} value={cards[i][0]} sub={cards[i][1]} />
        ))}
      </div>
      <H2>Problems to fix before filing</H2>
      <Table cols={[["a", "Invoice / series", 160, "text"], ["b", "Party", 260, "text"], ["c", "What is wrong", 600, "text"]]} rows={issues} maxHeight={260} />
      <Row>
        <Stretch />
        <Btn text="Open the Excel working" kind="good" onClick={() => downloadFile(engine, path)} disabled={!path} />
      </Row>
      <Card title="GSTR-2B matching - purchases and expenses">
        <Muted>Choose the period above (usually &apos;Last month&apos;) and click &apos;1. Get 2B from MV Company app &amp; match&apos; - the Desk takes Gudakesa&apos;s GSTR-2B straight from the MV Company app and matches it. Bills in 2B but not in the books can then be entered in Tally from here.</Muted>
        <Row>
          <Btn text="1. Get 2B from MV Company app & match" kind="primary" onClick={mvc2b} />
          <Btn text="Choose 2B file & match…" onClick={file2b} />
          <Btn text="Where is the 2B? (guide)" onClick={() => guide()} />
          <Btn text="Open the 2B Excel" onClick={() => b2.path && downloadFile(engine, b2.path)} />
          <Stretch />
          <L>Show</L>
          <Select value={f2b} onChange={setF2b} options={F2B} />
        </Row>
        <Table cols={G_COLS} rows={b2.rows} sel={s.sel} setSel={s.setSel} tint={(d) => ({ color: d.posted ? "#EAF6EE" : col[String(d.status)] ?? "#FDECEA", col: 0 })} height={300} />
        <Row>
          <span style={{ color: inp && !inp.ok ? BAD : "#6B7280" }}>{inp?.text}</span>
          <Stretch />
          <Btn text="Change input ledgers…" onClick={chooseInputs} />
        </Row>
        <Row>
          <Btn text="Choose ledger for selected…" onClick={choose2b} />
          <Check checked={mk} onChange={setMk} label="Create missing suppliers in Tally (Sundry Creditors, with GSTIN)" />
          <Stretch />
          <Muted>{b2.summary}</Muted>
          <Btn text="Enter selected in Tally" kind="good" onClick={post2b} />
        </Row>
      </Card>
    </Page>
  );
}

// ─── TDS ────────────────────────────────────────────────────────────────────
export function TdsPage() {
  const { engine, run, info } = useDesk();
  const per = usePeriod("fy");
  const [f26, setF26] = useState<{ name: string; path: string } | null>(null);
  const [tab, setTab] = useState("recon");
  const [w, setW] = useState<{ path: string; recon: Row_[]; pay: Row_[] }>({ path: "", recon: [], pay: [] });
  async function pick() {
    const [f] = await pickFiles(".txt,.xlsx,.csv");
    if (f) setF26({ name: f.name, path: await upload(engine, "tds", f) });
  }
  async function prepare() {
    const r = await run("Reading Tally …", () => engine.call<typeof w>("webui.run_tds", [per.d1, per.d2, f26?.path ?? null]));
    if (r) setW(r);
  }
  async function check() {
    const r = await run("Reading Tally …", () => engine.call<{ path: string; text: string }>("webui.run_tds_check", [per.d1, per.d2]));
    if (r) {
      await info("TDS checking", r.text);
      await downloadFile(engine, r.path);
    }
  }
  async function propose() {
    const k = await run("Reading Tally …", () => engine.call<number>("services.propose_vendor_list"));
    if (k !== undefined) await info("Suppliers", `${k} supplier(s) proposed. Check them in Masters > TDS on suppliers and tick Confirmed.`);
  }
  return (
    <Page title="TDS working" subtitle="TDS receivable (customers) vs Form 26AS, and TDS payable with due dates.">
      <Row>
        {per.bar()}
        <Muted>{f26 ? `26AS: ${f26.name}` : "optional: 26AS text file from TRACES (or Excel)"}</Muted>
        <Btn text="Browse…" onClick={pick} />
        <Btn text="Prepare TDS working" kind="primary" onClick={prepare} />
      </Row>
      <Row>
        <Btn text="TDS checking" kind="primary" onClick={check} tip="What should be deducted vs what was, deposits and interest, return sheets, Form 16A" />
        <Btn text="Propose supplier list from Tally" onClick={propose} tip="MV then corrects it in Masters > TDS on suppliers" />
      </Row>
      <Tabs tabs={[["recon", "Receivable vs 26AS"], ["pay", "Payable month-wise"]]} value={tab} onChange={setTab} />
      {tab === "recon" ? (
        <Table
          cols={[["p", "Customer", 300, "text"], ["e", "Expected (our bills)", 140, "money"], ["b", "Booked in Tally", 140, "money"], ["a", "As per 26AS", 130, "money"], ["d", "Difference", 120, "money"], ["x", "Action", 400, "text"]]}
          rows={w.recon}
          tint={(d) => ({ color: Math.abs(Number(d.d)) < 1 ? "#EAF6EE" : "#FFF8E1", col: 4 })}
          maxHeight="55vh"
        />
      ) : (
        <Table cols={[["m", "Month", 80, "text"], ["l", "TDS ledger", 180, "text"], ["d", "Deducted", 130, "money"], ["p", "Paid", 130, "money"], ["due", "Due date", 100, "date"]]} rows={w.pay} maxHeight="55vh" />
      )}
      <Row>
        <Stretch />
        <Btn text="Open the Excel working" kind="good" onClick={() => downloadFile(engine, w.path)} disabled={!w.path} />
      </Row>
    </Page>
  );
}

// ─── MIS ────────────────────────────────────────────────────────────────────
interface MisView {
  k: [string, string][];
  chart: [string, number][];
  ageing: Row_[];
  pl: Row_[];
  path: string;
  pdf: string;
}
export function MisPage() {
  const { engine, run } = useDesk();
  const per = usePeriod("fy");
  const [d, setD] = useState<{ when: string; view: MisView | null }>({ when: "", view: null });
  useEffect(() => {
    engine.call<typeof d>("webui.mis_last").then(setD);
  }, [engine]);
  async function update() {
    const r = await run("Reading Tally …", () => engine.call<typeof d>("webui.run_mis", [per.d1, per.d2]));
    if (r) setD(r);
  }
  const v = d.view;
  const tiles: [string, string][] = [
    ["Taxable sales", "#1F4E9D"],
    ["Receivable now", WARN],
    ["Over 90 days", BAD],
    ["Net profit*", ACCENT2],
    ["Bank + cash now", "#1F4E9D"],
    ["We owe suppliers", WARN],
    ["GST payable", "#6D28D9"],
    ["TDS to claim", "#0F766E"],
  ];
  return (
    <Page title="MIS" subtitle="Made automatically every day while Tally is open - nothing to click. Excel with full detail + a one-page PDF for the client.">
      <Row>
        {per.bar()}
        <Stretch />
        <Btn text="Update now" kind="primary" onClick={update} />
      </Row>
      <Muted>{d.when}</Muted>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }}>
        {tiles.map(([t, c], i) => (
          <Stat key={t} title={t} value={v?.k[i][0] ?? "-"} sub={v?.k[i][1] ?? ""} color={c} />
        ))}
      </div>
      <div className="gk-row" style={{ alignItems: "stretch", flexWrap: "nowrap" }}>
        <Card style={{ flex: 3, minWidth: 0 }}>
          <BarChart title="Sales by month (taxable)" data={v?.chart ?? []} />
        </Card>
        <Card title="Receivables ageing" style={{ flex: 4, minWidth: 0 }}>
          <Table cols={[["p", "Customer", 220, "text"], ["a", "0-30", 90, "money"], ["b", "31-60", 90, "money"], ["c", "61-90", 90, "money"], ["d", ">90", 100, "money"], ["t", "Total", 110, "money"]]} rows={v?.ageing ?? []} maxHeight={300} />
        </Card>
      </div>
      <Card title="Profit by month (from Tally entries; * before depreciation / provisions)">
        <Table cols={[["m", "Month", 80, "text"], ["s", "Sales", 120, "money"], ["gp", "Gross profit", 120, "money"], ["e", "Indirect expenses", 130, "money"], ["n", "Net profit", 120, "money"], ["p", "Margin %", 80, "num"]]} rows={v?.pl ?? []} maxHeight={240} />
      </Card>
      <Row>
        <Stretch />
        <Btn text="Open the PDF summary (for the client)" onClick={() => v?.pdf && openFile(engine, v.pdf)} disabled={!v?.pdf} />
        <Btn text="Open the Excel MIS" kind="good" onClick={() => v?.path && downloadFile(engine, v.path)} disabled={!v?.path} />
      </Row>
    </Page>
  );
}

