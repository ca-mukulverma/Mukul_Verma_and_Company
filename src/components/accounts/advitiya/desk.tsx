"use client";

// Advitiya Imaging Desk in its own window (docs/ACCOUNTS.md section 6). The same window as Mangalnath & Clump (the MVC
// Desk Standard: company bar, standard menu, four steps, green / amber / red / grey) with this client's pack
// (accounts-engine/mc/mvc/packs/advitiya.py) and its own screens for the SOP: Sales from the Day Sheet, expense and
// consumable vouchers (on Purchases), Loans, TDS, Payroll; Reports & Send has the visit list, questions and contacts.
import React, { useCallback, useEffect, useState } from "react";
import { Btn, Card, Check, Combo, DeskContext, Page, Row, Select, Strip, Table, Text, copyText, type Col } from "../gudakesa/ui";
import { StandardDesk, useMc, type DeskConfig, type HomeCompany } from "../mc/desk";
import { BankPage } from "../mc/bank";
import { entryPage } from "./entry";

const ADV_CONFIG: DeskConfig = {
  code: "advitiya",
  worker: "/accounts/advitiya/advitiya-worker.mjs",
  meApi: "/api/accounts/advitiya/me",
  title: "Advitiya Imaging Desk",
  subtitle: "Advitiya Imaging & Medical Systems Pvt Ltd · by MVC & Company",
  extVersion: "1.8.0",
  controlCentre: (
    <>
      For the Suspense phone link: Admin → Control Centre → Clients → Add: code ADVITIYA (Advitiya Imaging &amp; Medical Systems), app &quot;MVC Desk&quot;. No key is needed in this window.
    </>
  ),
  pages: {
    bank: BankPage,
    sales: entryPage("sales"),
    purchases: entryPage("purchases"),
    loans: entryPage("loans"),
    tds: entryPage("tds"),
    payroll: entryPage("payroll"),
    reports: ReportsPage,
  },
  homeExtra: Pending,
  homeFoot: Later,
  settingsExtra: AdvSettings,
};

export function AdvitiyaDesk() {
  return <StandardDesk cfg={ADV_CONFIG} />;
}

// ─── Home: where the books stand (the status sheet MVC started from) and what the desk posted since ────────────────
function Pending({ company }: { company: HomeCompany }) {
  const { engine, go } = useMc();
  const [items, setItems] = useState(company.pending ?? []);
  if (!items.length) return null;
  const fmt = (d: string) => (d ? new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
  return (
    <div style={{ borderTop: "1px solid #E3E8F0", paddingTop: 8 }}>
      <div className="gk-h2">Where the books stand (pending work)</div>
      {items.map((p, i) => (
        <div key={i} style={{ display: "flex", gap: 8, alignItems: "center", opacity: p.done ? 0.55 : 1 }}>
          <span style={{ color: p.done ? "#1E6B45" : "#8A5300", fontSize: 16 }}>●</span>
          <div style={{ flex: 1 }}>
            {p.text}
            <div className="gk-muted" style={{ fontSize: 12 }}>
              {p.module_name} · entered up to {fmt(p.upto)}
              {p.posted_upto ? ` (desk posted up to ${fmt(p.posted_upto)})` : ""}
            </div>
          </div>
          <Btn text="Open" onClick={() => go(p.module)} />
          <Btn
            text={p.done ? "Undo" : "Done ✓"}
            onClick={async () => {
              await engine.call("pending_done", [company.code, p.module, p.text, !p.done]);
              setItems((xs) => xs.map((x, j) => (j === i ? { ...x, done: !x.done } : x)));
            }}
          />
        </div>
      ))}
    </div>
  );
}

function Later() {
  const { st } = useMc();
  if (!st.future?.length) return null;
  return (
    <Card title="To take up with the client (later)">
      {st.future.map((f) => (
        <div key={f}>• {f}</div>
      ))}
    </Card>
  );
}

// ─── Reports & Send: monthly visit list, questions for Dr. Rajeev Misra, contacts, the Suspense list ─────────────
interface Q {
  i: number;
  text: string;
  module: string;
  by: string;
  at: string;
  answer: string;
  [k: string]: unknown;
}
const Q_COLS: Col[] = [
  ["at", "When", 140, "text"],
  ["module", "Screen", 80, "text"],
  ["text", "Question", 420, "text"],
  ["by", "By", 110, "text"],
  ["answer", "Answer", 240, "text"],
];

function ReportsPage() {
  const { engine, st, company, go } = useMc();
  const { run, info, prompt, toast } = React.useContext(DeskContext)!;
  const [visit, setVisit] = useState<{ month: string; items: { text: string; got: boolean }[]; message: string } | null>(null);
  const [month, setMonth] = useState("");
  const [qs, setQs] = useState<Q[]>([]);
  const [allQ, setAllQ] = useState(false);
  const loadVisit = useCallback((m?: string) => engine.call<NonNullable<typeof visit>>("visit_list", [m ?? ""]).then((v) => {
    setVisit(v);
    setMonth(v.month);
  }), [engine]);
  const loadQ = useCallback(() => engine.call<Q[]>("questions", [allQ]).then(setQs), [engine, allQ]);
  useEffect(() => {
    loadVisit().catch(() => undefined);
  }, [loadVisit]);
  useEffect(() => {
    loadQ().catch(() => setQs([]));
  }, [loadQ]);
  const send = async (text: string, what: string) => {
    try {
      await copyText(text);
      toast(`${what} copied – paste it in WhatsApp`);
    } catch {
      info(what, text);
    }
  };
  return (
    <Page title="Reports & Send" subtitle={company.tally_name}>
      <Card title="Contacts (SOP 2) – do not call for small things; send the questions together">
        {(st.contacts ?? []).map(([name, phone, what]) => (
          <div key={name}>
            <b>{name}</b> · <a href={`tel:${phone.replace(/\s/g, "")}`}>{phone}</a> · <span className="gk-muted">{what}</span>
          </div>
        ))}
      </Card>
      <Card title="Monthly visit: data to collect (SOP 3)">
        <Row>
          <span>Month</span>
          <Text value={month} onChange={setMonth} width={100} placeholder="YYYY-MM" />
          <Btn text="Show" onClick={() => loadVisit(month)} />
          <Btn text="Copy message for Dr. Rajeev Misra" kind="primary" onClick={() => visit && send(visit.message, "Message")} tip="Call / message before going, so the data is ready" />
        </Row>
        {visit?.items.map((it) => (
          <Check
            key={it.text}
            checked={it.got}
            label={it.text}
            onChange={async (v) => {
              await engine.call("visit_mark", [visit.month, it.text, v]);
              loadVisit(visit.month);
            }}
          />
        ))}
        <span className="gk-muted">Tick what was received; the message lists only what is still to come.</span>
      </Card>
      <Card title={`Questions for ${st.contact || "the client"} (all together)`}>
        <Row>
          <Btn
            text="Add question…"
            onClick={async () => {
              const t = await prompt("Question", "Write the doubt (e.g. 'Voucher 214 dt 12-Nov: what is ₹ 2,300 \"misc\"?')", "", { multiline: true });
              if (!t) return;
              await engine.call("question_add", [t, "reports"]);
              loadQ();
            }}
          />
          <Btn
            text="Copy all open questions"
            kind="primary"
            onClick={async () => {
              const m = await engine.call<string>("questions_message");
              if (!m) return info("Questions", "No open question.");
              send(m, "Questions");
            }}
          />
          <Btn
            text="Write answer…"
            onClick={async () => {
              const open = qs.filter((q) => !q.answer);
              if (!open.length) return info("Answer", "No open question.");
              const pick = open[0];
              const a = await prompt("Answer", `${pick.text}\n\nAnswer from ${st.contact || "the client"}:`, "", { multiline: true });
              if (!a) return;
              await run("Saving …", () => engine.call("question_answer", [pick.i, a]));
              loadQ();
            }}
          />
          <span className="gk-stretch" />
          <Check checked={allQ} onChange={setAllQ} label="Show answered too" />
        </Row>
        <Table cols={Q_COLS} rows={qs} maxHeight={300} />
      </Card>
      <Card title="Other reports">
        <Row>
          <Btn text="Suspense list (Bank → ④)" onClick={() => go("bank")} />
          <Btn text="UPI tie-up (Sales → ④)" onClick={() => go("sales")} />
          <Btn text="TDS return data (TDS → ④)" onClick={() => go("tds")} />
          <Btn text="Loan balances (Loans → ④)" onClick={() => go("loans")} />
        </Row>
      </Card>
    </Page>
  );
}

// ─── Settings: the company name in Tally, the ledger map, voucher types for sales ────────────────────────────────
interface MapRow {
  head: string;
  label: string;
  ledger: string;
  sure: boolean;
  set: boolean;
  how: string;
}
function AdvSettings() {
  const { engine, st, setSt, company } = useMc();
  const { run, toast, info } = React.useContext(DeskContext)!;
  const [name, setName] = useState(st.tally_names?.[company.code] ?? "");
  const [from, setFrom] = useState(st.books_from?.[company.code] ?? "");
  const [map, setMap] = useState<MapRow[]>([]);
  const [ledgers, setLedgers] = useState<string[]>([]);
  const [vt, setVt] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState<{ head: string; ledger: string } | null>(null);
  const [learnt, setLearnt] = useState<{ at?: string; vouchers?: number } | null>(null);
  const load = useCallback(async () => {
    setMap(await engine.call<MapRow[]>("ledger_map"));
    setLearnt(await engine.call<{ at?: string; vouchers?: number }>("learnt_info"));
    setVt(await engine.call<Record<string, string>>("vch_types"));
  }, [engine]);
  useEffect(() => {
    load().catch(() => undefined);
    engine.call<{ name: string }[]>("ledgers").then((l) => setLedgers(l.map((x) => x.name))).catch(() => undefined);
  }, [load, engine]);
  return (
    <>
      <Card title="Company name in Tally">
        <span className="gk-muted">
          The desk reads and posts only in this company: now &quot;{company.tally_name}&quot;. If the company has another name in Tally (see the F3 list), write it here exactly; leave blank for the desk&apos;s own name (ADVITIYA IMAGING &amp; MEDICAL SYSTEMS PRIVATE LIMITED).
        </span>
        <Row>
          <Text value={name} onChange={setName} width={460} placeholder="Exact name as in Tally" />
          <Btn
            text="Save"
            kind="primary"
            onClick={async () => {
              const s = await run("Saving …", () => engine.call("set_tally_name", [company.code, name]));
              if (s) {
                setSt(s as typeof st);
                toast("Saved");
              }
            }}
          />
        </Row>
      </Card>
      <Card title="Work from (current year only)">
        <span className="gk-muted">The desk enters nothing dated before this day. Earlier years in Tally are only read to learn the ledgers (bank memory, entries already made).</span>
        <Row>
          <Text value={from} onChange={setFrom} width={140} placeholder="YYYY-MM-DD" />
          <Btn
            text="Save"
            kind="primary"
            onClick={async () => {
              const s = await run("Saving …", () => engine.call("set_books_from", [company.code, from.trim()]));
              if (s) {
                setSt(s as typeof st);
                toast("Saved");
              }
            }}
          />
        </Row>
      </Card>
      <Card title="Learn from Tally (last year's books)">
        <span className="gk-muted">
          Reads this company&apos;s vouchers from a year before &quot;Work from&quot; up to today and sets the ledgers and voucher types the client uses: Day Sheet sales, UPI, UPI charges, Madhuban credit sales, salary and staff ledgers, loan interest, TDS ledger of each section. Nothing is posted. Ledgers staff chose themselves are kept.
        </span>
        <Row>
          <Btn
            text="Learn from Tally"
            kind="primary"
            onClick={async () => {
              const r = await run("Reading last year's books from Tally …", () => engine.call<{ message: string }>("learn_from_tally"));
              if (r) {
                await info("Learnt from Tally", r.message);
                load();
              }
            }}
          />
          {learnt?.at && <span className="gk-muted">Last learnt {learnt.at.replace("T", " ")} from {learnt.vouchers} vouchers.</span>}
        </Row>
      </Card>
      <Card title="Ledger map: which Tally ledger each part of an entry goes to">
        <span className="gk-muted">Guessed from the Tally ledger names until someone confirms (Accept, or Choose ledger with Remember). Change one here when needed.</span>
        <Table
          cols={[
            ["label", "Part of the entry", 280, "text"],
            ["ledger", "Tally ledger", 260, "text"],
            ["how", "How", 120, "text"],
          ]}
          rows={map.map((m) => ({ ...m, how: m.how === "learnt" ? "learnt from Tally" : m.how }))}
          maxHeight={340}
          onDouble={(r) => setEdit({ head: r.head, ledger: r.ledger })}
          tint={(r) => (!r.ledger ? { color: "#FBE0DE" } : r.set ? null : { color: "#FFF1D6" })}
        />
        <span className="gk-muted">Double-click a row to change it.</span>
        {edit && (
          <Row>
            <b>{map.find((m) => m.head === edit.head)?.label}</b>
            <Combo value={edit.ledger} onChange={(v) => setEdit({ ...edit, ledger: v })} items={ledgers} width={340} />
            <Btn
              text="Save"
              kind="primary"
              onClick={async () => {
                await run("Saving …", () => engine.call("ledger_map_set", [edit.head, edit.ledger]));
                setEdit(null);
                load();
              }}
            />
            <Btn text="Cancel" onClick={() => setEdit(null)} />
          </Row>
        )}
      </Card>
      <Card title="Voucher types for sales (keep what earlier months used in Tally)">
        {(
          [
            ["sales_cash", "Cash sales (Cash Dr / Sales Cr)"],
            ["sales_upi", "UPI sales (UPI A/c Dr / Sales Cr)"],
            ["sales_credit", "Credit sales (Party Dr / Sales Cr)"],
          ] as const
        ).map(([k, label]) => (
          <Row key={k}>
            <span style={{ width: 300 }}>{label}</span>
            <Select
              value={vt[k] ?? "Receipt"}
              onChange={async (v) => {
                await run("Saving …", () => engine.call("set_vch_type", [k, v]));
                setVt({ ...vt, [k]: v });
              }}
              options={["Receipt", "Journal", "Sales"]}
              width={160}
            />
          </Row>
        ))}
        <Strip level="grey">SOP 4: follow the ledgers and the way earlier months were entered. Check one posted day in Tally before posting a whole month.</Strip>
      </Card>
    </>
  );
}
