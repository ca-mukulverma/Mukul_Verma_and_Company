"use client";

// Suspense, Daily check, Month close, WhatsApp inbox, What the Desk has learnt (gk/ui/automation_pages.py)
import { useEffect, useState } from "react";
import { ACCENT2, Area, Btn, Combo, H2, L, Modal, Muted, Page, Row, Select, Stretch, Table, WARN, copyText, downloadFile, inr, openFile, pickFiles, upload, useDesk, useSelection, type Col, type Row_ } from "../ui";

const GREEN = "#EAF6EE";
const YELLOW = "#FFF8E1";
const RED = "#FDECEA";
const GREY = "#F3F4F6";

function LedgerPick({ title, ledgers, value, close }: { title: string; ledgers: string[]; value: string; close: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  return (
    <Modal title={title} width={540} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="o" text="OK" kind="primary" onClick={() => close(v)} />]}>
      <Muted>Choose the Tally ledger (type to search)</Muted>
      <Combo value={v} onChange={setV} items={ledgers} width="100%" />
    </Modal>
  );
}
async function pickLedger(desk: ReturnType<typeof useDesk>, title: string, value: string) {
  const leds = await desk.engine.call<string[]>("services.ledger_list");
  return desk.dialog<string>((c) => <LedgerPick title={title} ledgers={leds} value={value} close={c} />);
}
async function reason(desk: ReturnType<typeof useDesk>, title: string, text: string) {
  const t = await desk.prompt(title, text);
  return t && t.trim() ? t.trim() : null;
}

// ─── Suspense ───────────────────────────────────────────────────────────────
const S_COLS: Col[] = [
  ["id", "Ref", 50, "num"],
  ["date", "Date", 90, "date"],
  ["bank", "Bank", 110, "text"],
  ["direction", "In/Out", 55, "text"],
  ["amount", "Amount", 110, "money"],
  ["narration", "Bank narration", 320, "text"],
  ["status", "Status", 85, "text"],
  ["age", "Days", 50, "num"],
  ["answer", "Client says", 240, "text"],
  ["ledger", "Ledger", 200, "text"],
  ["note", "Note", 200, "text"],
];
const S_COL: Record<string, string> = { UNKNOWN: RED, ASK: YELLOW, ANSWERED: "#E3F2FD", CLEARED: GREEN, EXPLAINED: GREY };

export function SuspensePage() {
  const desk = useDesk();
  const { engine, run, info, ask, results, dialog } = desk;
  const [flt, setFlt] = useState("Open");
  const [d, setD] = useState<{ rows: Row_[]; open: string[]; ageing: string; test: boolean }>({ rows: [], open: [], ageing: "", test: false });
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  const s = useSelection(d.rows);
  useEffect(() => {
    engine.call<typeof d>("webui.suspense_list", [flt]).then(setD);
  }, [engine, flt, n]);
  const sel = async () => {
    if (!s.selected.length) await info("Suspense", "Select item(s) first.");
    return s.selected;
  };
  async function askClient() {
    const rows = await sel();
    if (!rows.length) return;
    const k = await engine.call<number>("suspense.mark_ask", [rows.map((r) => r.id)]);
    await info("Ask client", `${k} item(s) will go to the client - click 'Make today's message'.`);
    reload();
  }
  async function makeMsg() {
    const f = await run("Making the message …", () => engine.call<{ text: string; xlsx: string; info: string } | null>("webui.suspense_message"));
    if (f === undefined) return;
    if (!f) return info("Suspense", "Nothing marked 'Ask client'.");
    await copyText(f.text).catch(() => undefined);
    await downloadFile(engine, f.xlsx);
    await info("Today's message", f.info);
    reload();
  }
  async function phone() {
    const got = await run("Asking the MV Company app …", () => engine.call<unknown[]>("suspense.fetch_link_answers"));
    if (got) await info("Phone answers", `${got.length} answer(s) received from the client's phone link.` + (got.length ? "\nCheck the ledger of each and Clear." : "\nNothing new yet."));
    reload();
  }
  async function link() {
    const url = await run("Updating the phone link …", () => engine.call<string | null>("suspense.publish_link"));
    if (url === undefined) return;
    if (!url) return info("Phone link", "No phone link: mark items 'Ask client' first, and connect the Desk to the MV Company app (Settings → MVC Control Centre).");
    await copyText(url).catch(() => undefined);
    await info("Phone link", `Copied:\n${url}\n\nThe client opens it on the phone, chooses what each entry is and the party, and presses Send. The same link works every day.`);
  }
  async function readExcel() {
    const [f] = await pickFiles(".xlsx");
    if (!f) return;
    const got = await run("Reading …", async () => engine.call<unknown[]>("suspense.read_answer_file", [await upload(engine, "suspense", f)]));
    if (got) await info("Answers", `${got.length} answer(s) read.` + (got.length ? "\nCheck the ledger of each and Clear." : ""));
    reload();
  }
  async function paste() {
    const t = await dialog<string>((c) => <PasteReply close={c} />);
    if (!t) return;
    const got = await engine.call<unknown[]>("suspense.match_text", [t]);
    await info("Answers", got.length ? `${got.length} item(s) matched.` : "Nothing matched - type the answer on the item instead.");
    reload();
  }
  async function fromTally() {
    const k = await run("Reading Tally …", () => engine.call<number>("webui.suspense_from_tally"));
    if (k !== undefined) await info("Suspense", `${k} new entr(ies) read from Tally's Suspense ledger.`);
    reload();
  }
  async function typeAnswer() {
    const r = s.current;
    if (!r) return;
    const t = await reason(desk, `S${r.id}`, "What is it (client's answer)?");
    if (t) {
      await engine.call("suspense.answer", [r.id, t]);
      reload();
    }
  }
  async function setLedger(r?: Row_ | null) {
    r = r ?? s.current;
    if (!r || r.status === "CLEARED") return;
    const v = await pickLedger(desk, `S${r.id} ₹ ${inr(r.amount)}`, String(r.ledger ?? ""));
    if (v) {
      await engine.call("webui.suspense_set_ledger", [r.id, v]);
      reload();
    }
  }
  async function explain() {
    const rows = await sel();
    const t = rows.length ? await reason(desk, "Keep", "Why is it kept (e.g. 'parked by MV')?") : null;
    if (t) {
      await engine.call("suspense.explain", [rows.map((r) => r.id), t]);
      reload();
    }
  }
  async function reopen() {
    const rows = await sel();
    if (rows.length) {
      await engine.call("suspense.reopen", [rows.map((r) => r.id)]);
      reload();
    }
  }
  async function clear() {
    const rows = (await sel()).filter((r) => r.status !== "CLEARED");
    if (!rows.length || !(await ask("Clear", `Post ${rows.length} item(s) to Tally with the chosen ledgers?` + (d.test ? "\n\nTEST COPY" : "")))) return;
    const res = await run("Posting …", () => engine.call<[boolean, string][]>("webui.suspense_clear", [rows.map((r) => r.id)]));
    if (res) await results("Suspense", res);
    reload();
  }
  return (
    <Page title="Suspense" subtitle="Bank entries nobody could identify. Mark 'Ask client' - the Desk makes one message + Excel every day until answered. Read the answers, choose the ledger, Clear (posts the bank line, or a journal for old Suspense in Tally).">
      <Row>
        <Btn text="Make today's message" kind="primary" onClick={makeMsg} tip="One message + Excel for the client, for every item marked 'Ask client'" />
        <Btn text="Get phone answers now" onClick={phone} />
        <Btn text="Copy phone link" onClick={link} />
        <Btn text="Read client's Excel…" onClick={readExcel} />
        <Btn text="Paste client's reply…" onClick={paste} />
        <Btn text="Read old Suspense from Tally" onClick={fromTally} />
        <Stretch />
        <Muted>{d.ageing}</Muted>
        <L>Show</L>
        <Select value={flt} onChange={setFlt} options={["Open", "Ask client", "Answered", "Cleared", "Explained", "All"]} />
      </Row>
      <Table cols={S_COLS} rows={d.rows} sel={s.sel} setSel={s.setSel} onDouble={setLedger} tint={(r) => ({ color: d.open.includes(String(r.status)) && Number(r.age) > 60 ? RED : S_COL[String(r.status)] ?? "", col: 6 })} maxHeight="60vh" />
      <Row>
        <Btn text="Ask client" onClick={askClient} />
        <Btn text="Type the answer…" onClick={typeAnswer} />
        <Btn text="Choose ledger…" onClick={() => setLedger()} />
        <Btn text="Keep with reason…" onClick={explain} tip="e.g. parked by MV - counts as done" />
        <Btn text="Back to open" onClick={reopen} />
        <Stretch />
        <Btn text="Clear selected (post)" kind="good" onClick={clear} />
      </Row>
    </Page>
  );
}

function PasteReply({ close }: { close: (v: string | null) => void }) {
  const [t, setT] = useState("");
  return (
    <Modal title="Client's reply" width={640} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="m" text="Match" kind="primary" onClick={() => close(t)} />]}>
      <Muted>Paste what the client typed (one answer per line, e.g. &apos;12-Nov 45,000 = salary advance to Ramesh&apos; or &apos;S14 - courier&apos;)</Muted>
      <Area value={t} onChange={setT} rows={12} />
    </Modal>
  );
}

// ─── Daily check ────────────────────────────────────────────────────────────
export function ChecksPage() {
  const desk = useDesk();
  const { engine, run, info } = desk;
  const [flt, setFlt] = useState("Open");
  const [d, setD] = useState<{ rows: Row_[]; state: string }>({ rows: [], state: "" });
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  const s = useSelection(d.rows);
  useEffect(() => {
    engine.call<typeof d>("webui.checks_list", [flt]).then(setD);
  }, [engine, flt, n]);
  async function runNow(day?: string) {
    const m = await run("Daily check …", () => engine.call<string>("webui.run_check", [day ?? null]));
    if (m && !day) await info("Daily check", m);
    reload();
  }
  async function runDay() {
    const t = await reason(desk, "Check one day", "Date (YYYY-MM-DD)");
    if (t) await runNow(t);
  }
  async function mark(status: string) {
    if (!s.selected.length) return info("Daily check", "Select item(s) first.");
    let why = "";
    if (status === "OK" || status === "QUERY") {
      const t = await reason(desk, status, status === "OK" ? "Why is it OK?" : "What was asked, to whom?");
      if (t === null) return;
      why = t;
    }
    await engine.call("checks.set_status", [s.selected.map((r) => r.id), status, why]);
    reload();
  }
  return (
    <Page title="Daily check" subtitle="Every day the Desk reads Tally (nothing is changed) and lists what needs a look. Mark each one OK (with a reason), Query or Fixed. An item marked OK is not raised again.">
      <Row>
        <Btn text="Run now" kind="primary" onClick={() => runNow()} tip="Checks the days not checked yet" />
        <Btn text="Check one day…" onClick={runDay} />
        <Stretch />
        <Muted>{d.state}</Muted>
        <L>Show</L>
        <Select value={flt} onChange={setFlt} options={["Open", "All"]} />
      </Row>
      <Table
        cols={[["day", "Day", 90, "date"], ["what", "Check", 260, "text"], ["detail", "What was found", 520, "text"], ["amount", "Amount", 110, "money0"], ["status", "Status", 70, "text"], ["reason", "Reason / note", 220, "text"], ["done_by", "By", 90, "text"]]}
        rows={d.rows}
        sel={s.sel}
        setSel={s.setSel}
        tint={(r) => ({ color: r.status === "OK" || r.status === "FIXED" ? GREEN : r.level === "red" ? RED : YELLOW, col: 1 })}
        maxHeight="64vh"
      />
      <Row>
        <Btn text="OK (with reason)…" kind="good" onClick={() => mark("OK")} />
        <Btn text="Query" onClick={() => mark("QUERY")} />
        <Btn text="Fixed" onClick={() => mark("FIXED")} />
        <Btn text="Back to open" onClick={() => mark("OPEN")} />
      </Row>
    </Page>
  );
}

// ─── Month close ────────────────────────────────────────────────────────────
export function ClosePage() {
  const desk = useDesk();
  const { engine, run, info, ask, isAdmin, isReviewer } = desk;
  const [months, setMonths] = useState<[string, string][]>([]);
  const [ym, setYm] = useState("");
  const [d, setD] = useState<{ items: Row_[]; state: string; closed: boolean }>({ items: [], state: "", closed: false });
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  const s = useSelection(d.items);
  useEffect(() => {
    engine.call<[string, string][]>("webui.close_months").then((m) => {
      setMonths(m);
      setYm(m[0][0]);
    });
  }, [engine]);
  useEffect(() => {
    if (ym) engine.call<typeof d>("webui.close_view", [ym]).then(setD);
  }, [engine, ym, n]);
  const label = months.find(([k]) => k === ym)?.[1] ?? ym;
  async function tick() {
    const r = s.current;
    if (!r || !r.manual) return info("Month close", "Select a '(tick)' item - the others are worked out by the Desk.");
    await engine.call("close.tick", [ym, r.key, !r._ok]);
    reload();
  }
  async function close() {
    if (!isReviewer) return info("Month close", "Only a reviewer or Admin can close a month.");
    if (!(await ask("Close month", `Close ${label}?\n\nThe Desk takes a snapshot from Tally and stops posting into this month.`))) return;
    const m = await run("Closing …", () => engine.call<string>("webui.close_month", [ym]));
    if (m) await info("Closed", m);
    reload();
  }
  async function reopen() {
    if (!isAdmin) return info("Month close", "Only Admin (MV) can reopen a closed month.");
    const t = await reason(desk, "Reopen", `Why reopen ${label}?`);
    if (t) {
      await engine.call("webui.reopen_month", [ym, t]);
      reload();
    }
  }
  return (
    <Page title="Month close" subtitle="Green ticks for the month, then a reviewer or Admin clicks Close month. A closed month cannot be posted into, and any later change in Tally shows as a red item in the Daily check. Only Admin can reopen.">
      <Row>
        <L>Month</L>
        <Select value={ym} onChange={setYm} options={months.map(([k]) => k)} labels={Object.fromEntries(months)} width={200} />
        <Stretch />
        <H2 style={{ margin: 0, color: d.closed ? ACCENT2 : WARN }}>{d.state}</H2>
      </Row>
      <Table cols={[["ok", "", 40, "text"], ["text", "Item", 520, "text"], ["detail", "Detail", 420, "text"], ["by", "", 80, "text"]]} rows={d.items} sel={s.sel} setSel={s.setSel} multi={false} tint={(r) => ({ color: r._ok ? GREEN : RED, col: 0 })} maxHeight="64vh" />
      <Row>
        <Btn text="Tick / untick" onClick={tick} tip="Only for the items you check yourself" />
        <Stretch />
        <Btn text="Reopen (Admin)…" kind="danger" onClick={reopen} />
        <Btn text="Close month" kind="good" onClick={close} />
      </Row>
    </Page>
  );
}

// ─── WhatsApp inbox ─────────────────────────────────────────────────────────
export function InboxPage() {
  const { engine, run, info, choose } = useDesk();
  const [flt, setFlt] = useState("Waiting");
  const [d, setD] = useState<{ rows: Row_[]; kinds: Record<string, string>; state: string }>({ rows: [], kinds: {}, state: "" });
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  const s = useSelection(d.rows);
  useEffect(() => {
    engine.call<typeof d>("webui.inbox", [flt === "Waiting"]).then(setD);
  }, [engine, flt, n]);
  async function fetchNow() {
    const m = await run("Collecting from MVC …", () => engine.call<string>("webui.inbox_fetch"));
    if (m) await info("WhatsApp", m);
    reload();
  }
  async function open(r?: Row_ | null) {
    r = r ?? s.current;
    if (r?.path) await openFile(engine, String(r.path));
  }
  async function use() {
    const r = s.current;
    if (!r) return;
    const m = await run("Using …", () => engine.call<string>("intake.use", [r.id]));
    if (m) await info("Done", m);
    reload();
  }
  async function refile() {
    const r = s.current;
    if (!r) return;
    const names = Object.values(d.kinds);
    const k = await choose("Re-file", "This is a …", names);
    if (!k) return;
    const kind = Object.entries(d.kinds).find(([, v]) => v === k)?.[0];
    const m = await run("Using …", () => engine.call<string>("intake.refile", [r.id, kind]));
    if (m) await info("Done", m + "\n\nThe Desk will remember this.");
    reload();
  }
  async function done() {
    if (!s.selected.length) return;
    await engine.call("intake.done", [s.selected.map((r) => r.id)]);
    reload();
  }
  return (
    <Page title="WhatsApp inbox" subtitle="Files and messages from the Gudakesa WhatsApp group, collected from MVC at 11:30, 1, 4 and 7. Bank statements, purchase bills, POs and suspense answers are used automatically (nothing is posted). The rest wait here: Use, or Re-file if the Desk guessed wrong.">
      <Row>
        <Btn text="Get WhatsApp files now" kind="primary" onClick={fetchNow} />
        <Stretch />
        <Muted>{d.state}</Muted>
        <L>Show</L>
        <Select value={flt} onChange={setFlt} options={["Waiting", "All"]} />
      </Row>
      <Table
        cols={[["received_at", "Received", 130, "text"], ["sender_name", "From", 130, "text"], ["file_name", "File", 240, "text"], ["caption", "Message", 260, "text"], ["what", "Kind", 170, "text"], ["status", "Status", 70, "text"], ["note", "What happened", 300, "text"]]}
        rows={d.rows}
        sel={s.sel}
        setSel={s.setSel}
        onDouble={open}
        tint={(r) => ({ color: r.status === "NEW" ? YELLOW : GREEN, col: 5 })}
        maxHeight="64vh"
      />
      <Row>
        <Btn text="Open file" onClick={() => open()} />
        <Btn text="Use" kind="good" onClick={use} />
        <Btn text="Re-file as…" onClick={refile} />
        <Btn text="Done" onClick={done} />
      </Row>
    </Page>
  );
}

// ─── What the Desk has learnt ───────────────────────────────────────────────
export function LearntDialog({ close }: { close: (v: boolean | null) => void }) {
  const desk = useDesk();
  const { engine } = desk;
  const [rows, setRows] = useState<Row_[]>([]);
  const [n, setN] = useState(0);
  const s = useSelection(rows);
  useEffect(() => {
    engine.call<Row_[]>("memory.listing").then(setRows);
  }, [engine, n]);
  async function correct() {
    const r = s.current;
    if (!r) return;
    const v = await pickLedger(desk, String(r.key), String(r.ledger ?? ""));
    if (v) {
      await engine.call("memory.correct", [r.key, r.direction, r.ledger, v]);
      setN((x) => x + 1);
    }
  }
  async function forget() {
    for (const r of s.selected) await engine.call("memory.forget", [r.key, r.direction, r.ledger]);
    setN((x) => x + 1);
  }
  return (
    <Modal title="What the Desk has learnt (bank)" width={1050} foot={[<Btn key="c" text="Correct…" onClick={correct} />, <Btn key="f" text="Forget" kind="danger" onClick={forget} />, <Stretch key="s" />, <Btn key="x" text="Close" kind="primary" onClick={() => close(true)} />]}>
      <Muted>Narration → ledger the Desk has seen. &apos;LEDGER:&apos; rows come from Tally&apos;s history (the ledger&apos;s name in a narration). Wrong one? Correct or forget it.</Muted>
      <Table cols={[["key", "Narration (cleaned)", 300, "text"], ["direction", "In/Out", 60, "text"], ["ledger", "Ledger", 240, "text"], ["count", "Seen", 55, "num"], ["last_used", "Last", 90, "date"], ["source", "From", 110, "text"]]} rows={rows} sel={s.sel} setSel={s.setSel} maxHeight="56vh" />
    </Modal>
  );
}
