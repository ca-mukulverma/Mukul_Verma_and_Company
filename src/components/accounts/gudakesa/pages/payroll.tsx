"use client";

// Payroll (gk/ui/payroll_page.py), Rules (gk/ui/rules_page.py), Users & admin (gk/ui/admin_page.py)
import { useEffect, useState } from "react";
import { AccountsAllotment } from "@/components/accounts/allotment";
import { ACCENT2, BAD, Btn, Check, DateIn, Form, H2, L, Modal, Muted, Page, Row, Select, Stretch, Strip, Table, Tabs, Text, Area, WARN, downloadFile, inr, todayIso, useDesk, useSelection, type Row_ } from "../ui";
import { EditGrid, EMPLOYEES } from "./setup";

type RunCol = [string, string, number, boolean];
interface View {
  run: Row_ | null;
  lines: Row_[];
  state: string;
  level: "green" | "amber";
  summary: string;
  posted: boolean;
  cols: RunCol[];
}
interface Issue {
  code: string;
  text: string;
  level: string;
}

function RunTab() {
  const { engine, run, info, ask } = useDesk();
  const [months, setMonths] = useState<string[]>([]);
  const [month, setMonth] = useState("");
  const [v, setV] = useState<View | null>(null);
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({});
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    engine.call<string[]>("webui.payroll_months").then((m) => {
      setMonths(m);
      setMonth((x) => x || m[0]);
    });
  }, [engine, n]);
  useEffect(() => {
    if (!month) return;
    engine.call<View>("webui.payroll_view", [month]).then((x) => {
      setV(x);
      setEdits({});
    });
  }, [engine, month, n]);
  const cell = (l: Row_, k: string) => edits[String(l.id)]?.[k] ?? (l[k] === null || l[k] === undefined ? "" : String(l[k]));
  async function save(): Promise<boolean> {
    if (!v?.run) {
      await info("Payroll", "Press 'Start' first.");
      return false;
    }
    if (v.posted) {
      await info("Payroll", "This month is already posted to Tally and cannot be changed.");
      return false;
    }
    const edit = v.cols.filter((c) => c[3]).map((c) => c[0]);
    const inputs = v.lines.map((l) => [l.id, Object.fromEntries(edit.map((k) => [k, cell(l, k)]))]);
    try {
      setIssues(await engine.call<Issue[]>("webui.payroll_save", [month, inputs]));
      setN((x) => x + 1);
      return true;
    } catch (e) {
      await info("Payroll", String((e as Error).message ?? e));
      return false;
    }
  }
  async function start() {
    try {
      await engine.call("webui.payroll_start", [month]);
    } catch (e) {
      return info("Payroll", String((e as Error).message ?? e));
    }
    const x = await engine.call<View>("webui.payroll_view", [month]);
    setV(x);
    setIssues(await engine.call<Issue[]>("webui.payroll_save", [month, []]));
    setN((k) => k + 1);
  }
  async function files(which: string[]) {
    if (!v?.run) return;
    if (!v.posted && !(await save())) return;
    const paths = await run("Making files …", () => engine.call<string[]>("webui.payroll_files", [month, which]));
    for (const p of paths ?? []) await downloadFile(engine, p);
  }
  async function post() {
    if (!v?.run) return;
    if (!(await save())) return;
    if (!(await ask("Post salary", `Post the salary journal for ${month}?\n\n${v.summary}\n\nAfter posting, this month cannot be changed.`))) return;
    const m = await run("Posting …", () => engine.call<string>("services.post_salary_journal", [v.run!.id]));
    if (m) await info("Posted", m);
    setN((x) => x + 1);
  }
  const red = issues?.some((i) => i.level === "red");
  return (
    <>
      <Row>
        <L>Salary month (YYYY-MM)</L>
        <input className="gk-in" list="gk-pay-months" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 110 }} />
        <datalist id="gk-pay-months">
          {months.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <Btn text="Start / add new employees" kind="primary" onClick={start} tip="Creates the month for all active employees. Joining / leaving mid-month fills LOP." />
        <Btn text="Save changes & recalculate" onClick={save} />
        <Stretch />
        <H2 style={{ margin: 0, color: v?.level === "green" ? ACCENT2 : WARN }}>{v?.state ?? ""}</H2>
      </Row>
      <Muted>Type LOP days, arrears, bonus, advance recovery and other deductions in the white columns. Leave TDS blank to use the suggested TDS (new regime, from the Rules table). PF, ESIC and PT are worked out from the Rules table.</Muted>
      <div className="gk-tablewrap" style={{ maxHeight: "50vh" }}>
        <table className="gk-table">
          <thead>
            <tr>
              {v?.cols.map(([k, label, w]) => (
                <th key={k} style={{ minWidth: w }}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {v?.lines.map((l) => (
              <tr key={String(l.id)}>
                {v.cols.map(([k, , w, editable]) => {
                  const raw = l[k];
                  if (editable && !v.posted)
                    return (
                      <td key={k} style={{ padding: 2, background: "#FFFFFF" }}>
                        <input className="gk-cell" value={cell(l, k)} onChange={(e) => setEdits((o) => ({ ...o, [String(l.id)]: { ...o[String(l.id)], [k]: e.target.value } }))} style={{ width: w, textAlign: "right" }} />
                      </td>
                    );
                  const txt = typeof raw === "number" && k !== "notes" ? (["lop", "paid_days", "days_in_month"].includes(k) ? String(+raw.toFixed(2)) : inr(raw).slice(0, -3)) : raw === null || raw === undefined ? "" : String(raw);
                  const bg = k === "net" ? (Number(raw ?? 0) >= 0 ? "#EAF6EE" : "#FDECEA") : editable ? "#EEF2F8" : "#F3F4F6";
                  return (
                    <td key={k} className={["code", "name", "notes"].includes(k) ? "" : "num"} style={{ background: bg }} title={k === "notes" ? txt : undefined}>
                      {txt}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {issues !== null && (issues.length ? <div style={{ color: red ? BAD : WARN }}>{(red ? "✖ " : "⚠ ") + issues.map((i) => `${i.code}: ${i.text}`).join("   •   ")}</div> : <div style={{ color: ACCENT2 }}>✔ No problems found</div>)}
      <H2>{v?.summary ?? ""}</H2>
      <Row>
        <Btn text="Salary register (Excel)" onClick={() => files(["register"])} />
        <Btn text="Payslips (PDF)" onClick={() => files(["payslips"])} />
        <Btn text="PF ECR file" onClick={() => files(["ecr"])} />
        <Btn text="ESIC upload file" onClick={() => files(["esic"])} />
        <Stretch />
        <Btn text="Post salary journal to Tally" kind="good" onClick={post} />
      </Row>
    </>
  );
}

export function PayrollPage() {
  const { engine, run, info, ask } = useDesk();
  const [tab, setTab] = useState("run");
  async function find(reload: () => void) {
    const m = await run("Reading Tally …", () => engine.call<string>("webui.find_salary_ledgers"));
    reload();
    if (m) await info("Salary ledgers", m);
  }
  async function make(reload: () => void) {
    if (!(await ask("Create ledgers", "Create a salary ledger under the group 'Salary Payable' in Tally for every active employee who has none?"))) return;
    const made = await run("Creating ledgers in Tally …", () => engine.call<string[]>("services.create_employee_ledgers"));
    reload();
    if (made) await info("Salary ledgers", made.length ? "Created in Tally:\n" + made.join("\n") : "Every employee already has a salary ledger in Tally.");
  }
  return (
    <Page title="Payroll" subtitle="Employees, monthly salary, PF / ESIC / PT / TDS, payslips, PF ECR and ESIC files, and the salary journal in Tally. Rates come from the Rules screen.">
      <Tabs tabs={[["run", "Monthly salary"], ["emp", "Employees"]]} value={tab} onChange={setTab} />
      {tab === "run" ? (
        <RunTab />
      ) : (
        <EditGrid
          table="employees"
          cols={EMPLOYEES}
          hint="Monthly salary structure. 'PF on 15,000 only' = PF wages capped at the ceiling (untick to pay PF on full basic). 'EPS' = pension: untick for members who joined after Sep-2014 with basic above 15,000. ESIC is applied only when the monthly salary is within the ESIC limit. Save changes before finding / creating ledgers."
          extra={(reload) => (
            <>
              <Btn text="Find salary ledgers in Tally" onClick={() => find(reload)} tip="Fills 'Salary ledger in Tally' with the employee's ledger under the group Salary Payable" />
              <Btn text="Create missing salary ledgers" onClick={() => make(reload)} tip="Creates '<employee name>' under Salary Payable in Tally for employees who have none" />
            </>
          )}
        />
      )}
    </Page>
  );
}

// ─── Rules ──────────────────────────────────────────────────────────────────
const SRC_COLOR: Record<string, string> = { "built-in": "#F3F4F6", central: "#E3F2FD", local: "#F3E8FF" };

function ChangeDialog({ r, close }: { r: Row_; close: (v: boolean | null) => void }) {
  const { engine, info } = useDesk();
  const [val, setVal] = useState(String(r.value ?? ""));
  const [eff, setEff] = useState<string | null>(todayIso());
  const [note, setNote] = useState("");
  const [head, setHead] = useState("");
  useEffect(() => {
    engine.call<string>("webui.rule_head", [r]).then(setHead);
  }, [engine, r]);
  async function save() {
    try {
      await engine.call("webui.rule_change", [r.key, val, eff, note]);
      close(true);
    } catch (e) {
      await info("Value", String((e as Error).message ?? e));
    }
  }
  return (
    <Modal title="Change a rule for this office" width={640} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="v" text="Save change" kind="primary" onClick={save} />]}>
      <H2>{String(r.label || r.key)}</H2>
      <Muted>{head}</Muted>
      <Form
        rows={[
          ["New value", <Area key="v" value={val} onChange={setVal} rows={3} style={{ width: "100%" }} />],
          ["Applies from", <DateIn key="e" value={eff} onChange={setEff} />],
          ["Reason", <Text key="n" value={note} onChange={setNote} placeholder="why (e.g. notification no. / MV said on phone)" width="100%" />],
        ]}
      />
      <Muted>Numbers as plain numbers (12 or 8.33). Slabs keep the same [ ] layout as shown. MV sees office changes in the daily report.</Muted>
    </Modal>
  );
}

export function RulesPage() {
  const { engine, info, ask, dialog } = useDesk();
  const [on, setOn] = useState<string | null>(todayIso());
  const [find, setFind] = useState("");
  const [d, setD] = useState<{ rows: Row_[]; central: string }>({ rows: [], central: "" });
  const [n, setN] = useState(0);
  const s = useSelection(d.rows);
  useEffect(() => {
    engine.call<typeof d>("webui.rules_view", [on ?? todayIso(), find]).then(setD);
  }, [engine, on, find, n]);
  async function change(r?: Row_ | null) {
    r = r ?? s.current;
    if (r && (await dialog<boolean>((c) => <ChangeDialog r={r!} close={c} />))) setN((x) => x + 1);
  }
  async function undo() {
    const r = s.current;
    if (!r) return;
    if (r.source !== "local") return info("Undo", "Only office changes (purple) can be undone here.");
    if (await ask("Undo", `Remove the office change to '${r.label}' and go back to the published value?`)) {
      await engine.call("webui.rule_undo", [r.id, r.key]);
      setN((x) => x + 1);
    }
  }
  async function history() {
    const r = s.current;
    if (r) await info(String(r.label || r.key), await engine.call<string>("webui.rule_history", [r.key]));
  }
  return (
    <Page title="Rules (rates and limits)" subtitle="Every rate, limit and slab the app uses, with the date it applies from. MV publishes updates from the MVC Control Centre; the office can make its own change if needed.">
      <Row>
        <L>Rules in force on</L>
        <DateIn value={on} onChange={setOn} />
        <Text value={find} onChange={setFind} placeholder="Search (PF, ESIC, GST, TDS, slab …)" width={280} />
        <Stretch />
        <Muted>{d.central}</Muted>
      </Row>
      <Table
        cols={[["label", "What", 330, "text"], ["shown", "Value", 330, "text"], ["unit", "Unit", 130, "text"], ["effective_from", "From", 90, "date"], ["src", "Source", 170, "text"], ["key", "Rule code", 210, "text"], ["notes", "Notes", 300, "text"]]}
        rows={d.rows}
        sel={s.sel}
        setSel={s.setSel}
        multi={false}
        onDouble={change}
        tint={(r) => ({ color: SRC_COLOR[String(r.source)] ?? "#FFFFFF" })}
        maxHeight="66vh"
      />
      <Row>
        <Muted>Grey = built into the app   •   Blue = from MVC Control Centre   •   Purple = changed in this office</Muted>
        <Stretch />
        <Btn text="History of this rule" onClick={history} />
        <Btn text="Undo office change" kind="danger" onClick={undo} />
        <Btn text="Change for this office…" kind="primary" onClick={() => change()} />
      </Row>
    </Page>
  );
}

// ─── Users & admin ──────────────────────────────────────────────────────────
function FreshDialog({ counts, close }: { counts: string; close: (v: [boolean, boolean] | null) => void }) {
  const [emp, setEmp] = useState(false);
  const [mem, setMem] = useState(true);
  return (
    <Modal title="Clear trial data" width={660} foot={[<Stretch key="s" />, <Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="v" text="Clear trial data now" kind="danger" onClick={() => close([emp, mem])} />]}>
      <H2>Start using the Desk for real work</H2>
      <div style={{ whiteSpace: "pre-wrap" }}>
        {`This removes everything entered while testing: ${counts || "nothing"}.\n\nKEPT: settings and ledger names, Rules, customers, resources, bank accounts, keyword rules, TDS on suppliers, what the Desk learnt from Tally. (People and their levels are kept in the portal.)\n\nA full copy of the database is saved in backups first, and the trial PDFs / reports are moved to backups - nothing is lost for good. TALLY IS NOT TOUCHED.`}
      </div>
      <Check checked={emp} onChange={setEmp} label="Also remove employees (if they were entered only for testing)" />
      <Check checked={mem} onChange={setMem} label="Also forget what the bank memory learnt from TRIAL postings (recommended)" />
    </Modal>
  );
}

function DataEditor() {
  const { engine, info, ask, toast } = useDesk();
  const [tables, setTables] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [d, setD] = useState<{ cols: string[]; rows: Row_[]; hidden: string[] }>({ cols: [], rows: [], hidden: [] });
  const [cur, setCur] = useState<number | null>(null);
  const [edit, setEdit] = useState<{ r: number; c: string; v: string } | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    engine.call<string[]>("webui.admin_tables").then((t) => {
      setTables(t);
      setName((x) => x || t[0]);
    });
  }, [engine]);
  useEffect(() => {
    if (name) engine.call<typeof d>("webui.admin_table", [name]).then(setD);
  }, [engine, name, n]);
  async function commit() {
    if (!edit) return;
    const row = d.rows[edit.r];
    setEdit(null);
    try {
      await engine.call("webui.admin_save_cell", [name, row._rowid, edit.c, edit.v]);
      toast(`Saved: ${name}.${edit.c}`);
    } catch (e) {
      await info("Not saved", String((e as Error).message ?? e));
    }
    setN((x) => x + 1);
  }
  async function del() {
    if (cur === null) return;
    if (await ask("Delete row", `Delete this row from '${name}'? It is written to the Activity log, but cannot be undone here.`)) {
      await engine.call("webui.admin_delete_row", [name, d.rows[cur]._rowid]);
      setCur(null);
      setN((x) => x + 1);
    }
  }
  return (
    <>
      <Muted>Double-click a cell to change it, press Enter to save. Every change is written to the Activity log with the old and the new value. This does NOT change Tally.</Muted>
      <Row>
        <L>Table</L>
        <Select value={name} onChange={setName} options={tables} width={220} />
        <Btn text="Reload" onClick={() => setN((x) => x + 1)} />
        <Btn text="Delete row" kind="danger" onClick={del} />
      </Row>
      <div className="gk-tablewrap" style={{ maxHeight: "58vh" }}>
        <table className="gk-table">
          <thead>
            <tr>
              {d.cols.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.rows.map((r, i) => (
              <tr key={i} className={cur === i ? "sel" : ""} onClick={() => setCur(i)}>
                {d.cols.map((c) => (
                  <td key={c} onDoubleClick={() => !d.hidden.includes(c) && setEdit({ r: i, c, v: r[c] === null || r[c] === undefined ? "" : String(r[c]) })} style={{ maxWidth: 320 }}>
                    {edit && edit.r === i && edit.c === c ? (
                      <input
                        className="gk-cell"
                        autoFocus
                        value={edit.v}
                        onChange={(e) => setEdit({ ...edit, v: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commit();
                          if (e.key === "Escape") setEdit(null);
                        }}
                        onBlur={() => setEdit(null)}
                      />
                    ) : r[c] === null || r[c] === undefined ? (
                      ""
                    ) : (
                      String(r[c])
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function AdminPage() {
  const { engine, user, isAdmin, dialog, ask, results, go, info } = useDesk();
  const [tab, setTab] = useState("users");
  async function fresh() {
    if (!isAdmin) return info("Admin only", "Only the Admin can clear the trial data.");
    const counts = await engine.call<string>("webui.fresh_counts");
    const v = await dialog<[boolean, boolean]>((c) => <FreshDialog counts={counts} close={c} />);
    if (!v || !(await ask("Sure?", "Clear the trial data now? (backup is made first)"))) return;
    await results("Trial data cleared", await engine.call<[boolean, string][]>("webui.fresh_clear", [v[0], v[1]]));
    go("home");
  }
  return (
    <Page title="Users & admin" subtitle="Who may use the Gudakesa Desk (Staff / Reviewer), and direct changes to any data. Admin only.">
      <Row>
        <H2 style={{ margin: 0 }}>{`Signed in: ${user.name}` + (isAdmin ? "  (admin)" : `  (${user.role})`)}</H2>
        <Stretch />
        <Btn text="Clear trial data…" kind="danger" onClick={fresh} />
      </Row>
      {!isAdmin ? (
        <Strip level="amber">Only the Admin sees users and the data editor. Passwords are the portal&apos;s own (change yours in the MV Company app).</Strip>
      ) : (
        <>
          <Tabs tabs={[["users", "Users"], ["data", "Data editor (any table)"]]} value={tab} onChange={setTab} />
          {tab === "users" ? (
            <>
              <Muted>People sign in with their own MV Company app ID - the Activity log shows who did what. Give or take away the Gudakesa Desk here (Staff or Reviewer). If only one person is given it, that person is the reviewer.</Muted>
              <AccountsAllotment only="gudakesa" />
            </>
          ) : (
            <DataEditor />
          )}
        </>
      )}
    </Page>
  );
}
