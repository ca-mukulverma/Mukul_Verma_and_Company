"use client";

// Masters (EditGrid), Settings, Activity log (gk/ui/other_pages.py)
import React, { useEffect, useMemo, useState } from "react";
import { ACCENT2, BAD, Btn, Card, Page, Row, Stretch, Table, Tabs, Text, Muted, downloadFile, pickFiles, useDesk, type Row_ } from "../ui";

type GCol = [key: string, label: string, width: number, kind: "text" | "num" | "check"];

export function EditGrid({ table, cols, hint, extra }: { table: string; cols: GCol[]; hint?: string; extra?: (reload: () => void) => React.ReactNode }) {
  const { engine, ask, info } = useDesk();
  const [rows, setRows] = useState<Row_[]>([]);
  const [deleted, setDeleted] = useState<number[]>([]);
  const [cur, setCur] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  useEffect(() => {
    engine.call<Row_[]>("webui.master_rows", [table]).then((r) => {
      setRows(r);
      setDeleted([]);
      setCur(null);
    });
  }, [engine, table, n]);
  const shown = useMemo(() => {
    const q = search.toLowerCase();
    return rows.map((r, i) => [r, i] as const).filter(([r]) => !q || cols.map(([k]) => String(r[k] ?? "")).join(" ").toLowerCase().includes(q));
  }, [rows, search, cols]);
  const upd = (i: number, k: string, v: unknown) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  async function remove() {
    if (cur === null || !(await ask("Delete", "Delete this row?"))) return;
    const id = rows[cur]?.id;
    if (id) setDeleted((d) => [...d, Number(id)]);
    setRows((rs) => rs.filter((_, j) => j !== cur));
    setCur(null);
  }
  async function save() {
    try {
      const k = await engine.call<number>("webui.master_save", [table, cols, rows, deleted]);
      await info("Saved", `${k} row(s) saved.`);
      reload();
    } catch (e) {
      await info("Not saved", String((e as Error).message ?? e));
    }
  }
  return (
    <>
      {hint && <Muted>{hint}</Muted>}
      <Row>
        <Btn text="+ Add row" onClick={() => setRows((rs) => [...rs, {}])} />
        <Btn text="Delete row" kind="danger" onClick={remove} />
        {extra?.(reload)}
        <Stretch />
        <Text value={search} onChange={setSearch} placeholder="Search …" width={220} />
        <Btn text="Save changes" kind="primary" onClick={save} />
      </Row>
      <div className="gk-tablewrap" style={{ maxHeight: "66vh" }}>
        <table className="gk-table">
          <thead>
            <tr>
              {cols.map(([k, label, w]) => (
                <th key={k} style={{ minWidth: w }}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(([r, i]) => (
              <tr key={i} className={cur === i ? "sel" : ""} onClick={() => setCur(i)}>
                {cols.map(([k, , w, kind]) => (
                  <td key={k} style={{ padding: 2 }}>
                    {kind === "check" ? (
                      <input type="checkbox" checked={!!Number(r[k] ?? 0)} onChange={(e) => upd(i, k, e.target.checked ? 1 : 0)} />
                    ) : (
                      <input className="gk-cell" value={r[k] === null || r[k] === undefined ? "" : String(r[k])} onChange={(e) => upd(i, k, e.target.value)} style={{ width: w, textAlign: kind === "num" ? "right" : "left" }} />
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

export const EMPLOYEES: GCol[] = [
  ["code", "Code", 70, "text"],
  ["name", "Name", 170, "text"],
  ["designation", "Designation", 130, "text"],
  ["doj", "Joined (YYYY-MM-DD)", 115, "text"],
  ["dol", "Left (YYYY-MM-DD)", 110, "text"],
  ["pan", "PAN", 100, "text"],
  ["uan", "UAN (12 digits)", 110, "text"],
  ["esic_ip", "ESIC IP (10 digits)", 115, "text"],
  ["bank_ac", "Bank a/c", 130, "text"],
  ["ifsc", "IFSC", 100, "text"],
  ["basic", "Basic / month", 95, "num"],
  ["hra", "HRA", 80, "num"],
  ["special", "Special", 80, "num"],
  ["other", "Other", 80, "num"],
  ["pf", "PF", 40, "check"],
  ["pf_capped", "PF on 15,000 only", 105, "check"],
  ["eps", "EPS (pension)", 85, "check"],
  ["esic", "ESIC", 45, "check"],
  ["pt_state", "PT state", 95, "text"],
  ["regime", "Tax regime (New/Old)", 110, "text"],
  ["tally_ledger", "Salary ledger in Tally", 160, "text"],
  ["income_prev_employer", "Salary earlier this year (other employer / before app)", 150, "num"],
  ["tds_prev_employer", "TDS earlier this year", 110, "num"],
  ["active", "Active", 50, "check"],
  ["notes", "Notes", 250, "text"],
];
const CUST: GCol[] = [
  ["ledger", "Tally ledger (exact)", 260, "text"],
  ["print_name", "Print name", 220, "text"],
  ["address", "Address (lines with |)", 300, "text"],
  ["pin", "PIN", 70, "text"],
  ["state", "State", 100, "text"],
  ["gstin", "GSTIN", 140, "text"],
  ["supply_type", "Supply (Taxable/SEZ-LUT/Export-LUT)", 120, "text"],
  ["tds_pct", "TDS %", 60, "num"],
  ["credit_days", "Credit days", 75, "num"],
  ["round_off", "Round off YES/NO", 90, "text"],
  ["attn", "Attn (Remarks on bill)", 150, "text"],
  ["active", "Active", 55, "check"],
  ["notes", "Notes", 300, "text"],
];
const RES: GCol[] = [
  ["name", "Resource", 140, "text"],
  ["customer", "Customer ledger", 240, "text"],
  ["po_no", "PO no", 180, "text"],
  ["po_date", "PO date (YYYY-MM-DD)", 110, "text"],
  ["date_from", "From", 95, "text"],
  ["date_to", "To", 95, "text"],
  ["rate", "Monthly rate", 100, "num"],
  ["po_value", "PO value", 100, "num"],
  ["billed_before", "Billed before app", 110, "num"],
  ["role", "Role (printed)", 200, "text"],
  ["sales_ledger", "Sales ledger", 180, "text"],
  ["rounding", "Rounding (Paise/Rupee/Rupee down)", 110, "text"],
  ["active", "Active", 55, "check"],
  ["notes", "Notes", 300, "text"],
];
// the PDF password is not kept in the portal: the Bank screen asks for it and keeps it in this browser only
const BANKS: GCol[] = [
  ["name", "Name", 160, "text"],
  ["tally_ledger", "Tally bank ledger (exact)", 220, "text"],
  ["account_no", "Account no", 160, "text"],
];
const RULES: GCol[] = [
  ["keyword", "Word in narration", 180, "text"],
  ["direction", "IN / OUT / ANY", 90, "text"],
  ["vch_type", "Entry (Receipt/Payment/Contra)", 160, "text"],
  ["ledger", "Tally ledger", 240, "text"],
  ["note", "Note", 300, "text"],
];
const VEND: GCol[] = [
  ["ledger", "Supplier (Tally ledger)", 240, "text"],
  ["section", "Nature: PROFESSIONAL / TECHNICAL / CONTRACT.COMPANY / CONTRACT.INDIVIDUAL / RENT.BUILDING / RENT.MACHINERY / COMMISSION / NONE", 220, "text"],
  ["pan", "PAN", 100, "text"],
  ["rate", "Rate %", 60, "num"],
  ["ldc_no", "Lower-deduction cert no", 130, "text"],
  ["ldc_rate", "Cert rate %", 70, "num"],
  ["ldc_limit", "Cert limit", 90, "num"],
  ["ldc_from", "Cert from", 90, "text"],
  ["ldc_to", "Cert to", 90, "text"],
  ["confirmed", "Confirmed", 70, "check"],
  ["notes", "Why proposed / notes", 320, "text"],
];
const RECUR: GCol[] = [
  ["customer", "Customer ledger", 240, "text"],
  ["po_no", "PO no", 150, "text"],
  ["po_date", "PO date", 90, "text"],
  ["lines_json", 'Lines [{"ledger":"SOFTWARES","amount":10000,"description":"…"}]', 380, "text"],
  ["narration", "Narration", 200, "text"],
  ["every_months", "Every … months", 90, "num"],
  ["bill_day", "Bill day", 60, "num"],
  ["date_from", "From (YYYY-MM-DD)", 100, "text"],
  ["date_to", "To", 90, "text"],
  ["last_month", "Last made", 80, "text"],
  ["active", "Active", 55, "check"],
  ["notes", "Notes", 200, "text"],
];

export function MastersPage() {
  const { engine, run, info } = useDesk();
  const [tab, setTab] = useState("customers");
  async function sync(reload: () => void) {
    const m = await run("Reading Tally …", () => engine.call<string>("services.sync_customers"));
    if (m) await info("Customers", m);
    reload();
  }
  return (
    <Page title="Masters" subtitle="Customers, resources, bank accounts and bank rules. Edit in the grid and press Save changes.">
      <Tabs
        tabs={[
          ["customers", "Customers"],
          ["resources", "Resources"],
          ["bank_accounts", "Bank accounts"],
          ["bank_rules", "Bank rules"],
          ["vendor_tds", "TDS on suppliers"],
          ["recurring_bills", "Recurring bills"],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "customers" && <EditGrid key="c" table="customers" cols={CUST} hint="TDS % drives the TDS receivable journal. Round off NO keeps paise (Microgenesis)." extra={(r) => <Btn text="Update from Tally" onClick={() => sync(r)} />} />}
      {tab === "resources" && <EditGrid key="r" table="resources" cols={RES} />}
      {tab === "bank_accounts" && <EditGrid key="b" table="bank_accounts" cols={BANKS} hint="A PDF statement's password is asked on the Bank screen the first time and kept only in this browser on this computer (never saved in the portal)." />}
      {tab === "bank_rules" && <EditGrid key="br" table="bank_rules" cols={RULES} hint="When the word appears in a bank narration, the line gets this ledger automatically." />}
      {tab === "vendor_tds" && <EditGrid key="v" table="vendor_tds" cols={VEND} hint="Proposed from Tally (TDS working > Propose supplier list). MV checks each supplier, corrects the nature and ticks Confirmed - then it is never changed by the Desk." />}
      {tab === "recurring_bills" && <EditGrid key="rb" table="recurring_bills" cols={RECUR} hint="Bills that repeat (support, AMC, subscriptions). On the 1st the Desk makes a DRAFT order for each - staff check and mark READY." />}
    </Page>
  );
}

// ─── Settings ───────────────────────────────────────────────────────────────
interface SPage {
  rows: { k: string; v: string }[];
  ledgers: string[];
  central: string;
  central_error: boolean;
}
export function SettingsPage() {
  const { engine, run, info, ask, prompt, reloadSettings, user } = useDesk();
  const [d, setD] = useState<SPage | null>(null);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [n, setN] = useState(0);
  useEffect(() => {
    engine.call<SPage>("webui.settings_page").then((x) => {
      setD(x);
      setVals(Object.fromEntries(x.rows.map((r) => [r.k, r.v ?? ""])));
    });
  }, [engine, n]);
  async function save() {
    await engine.call("webui.settings_save", [vals]);
    await reloadSettings();
    await info("Saved", "Settings saved for everyone using the Desk.");
  }
  async function test() {
    const m = await run("Connecting to Tally …", () => engine.call<string>("webui.tally_test"));
    if (m) await info("Tally", m);
  }
  async function checkLedgers() {
    const m = await run("Reading ledgers from Tally …", () => engine.call<string>("webui.check_ledgers"));
    if (m) await info("Ledger names", m);
  }
  async function createLedgers() {
    const r = await run("Reading Tally …", () => engine.call<{ rows: Row_[]; text: string; test: boolean }>("webui.missing_ledgers"));
    if (!r) return;
    if (!r.rows.length) return info("Ledgers", "Tally already has every ledger the Desk needs.");
    if (!(await ask("Create ledgers", `Create these ${r.rows.length} ledger(s) in Tally?\n\n${r.text}\n\n` + (r.test ? "This is the TEST COPY." : "This is the LIVE company - try them in the test copy first.")))) return;
    const made = await run("Creating ledgers …", () => engine.call<string[]>("services.create_missing_ledgers"));
    if (made) await info("Ledgers", "Created:\n" + made.join("\n"));
  }
  async function tallyCheck() {
    const r = await run("Asking Tally …", () => engine.call<{ path: string; text: string }>("webui.tally_check"));
    if (!r) return;
    await downloadFile(engine, r.path);
    await info("Tally check", r.text);
  }
  async function stamp() {
    const [f] = await pickFiles(".png");
    if (!f) return;
    await engine.putFile("stamp_sign.png", f);
    await engine.call("webui.settings"); // saves the new image to the portal
    await info("Done", "New stamp will be used on the next invoices.");
  }
  async function centralTest() {
    const m = await run("Connecting …", () => engine.call<string>("webui.central_test"));
    if (m) await info("MVC Control Centre", m);
    setN((x) => x + 1);
  }
  async function support() {
    const note = await prompt("Support file for MVC", "What went wrong? (one line)");
    if (note === null) return;
    const m = await run("Sending to MVC …", () => engine.call<string>("webui.send_support", [note]));
    if (m) await info("Sent", m);
  }
  const ledgerKey = (k: string) => k.startsWith("Ledger ") || k.startsWith("Default Sales Ledger");
  return (
    <Page title="Settings" subtitle="Company details printed on the bill, Tally connection, ledger names. Shared by everyone using the Desk.">
      <Card title="This computer">
        <Muted>{`Signed in as ${user.name} (${user.role}) - the name shown in the Activity log. The data is kept in the MVC portal (private storage) and backed up there every day; Tally is reached through the MV Company Tally extension in this Chrome. Nothing is kept on this computer except the language choice and bank PDF passwords.`}</Muted>
      </Card>
      <Card title="MVC Control Centre">
        <div style={{ color: d?.central_error ? BAD : ACCENT2, whiteSpace: "pre-wrap" }}>{d?.central}</div>
        <Row>
          <Muted>Linked automatically through the portal (no key to paste). The daily report goes at 7 pm on weekdays while a Desk window is open.</Muted>
          <Stretch />
          <Btn text="Send support file to MVC" onClick={support} tip="Logs and settings names (no passwords) so MVC can see a problem" />
          <Btn text="Save & test" kind="primary" onClick={centralTest} />
        </Row>
      </Card>
      <Card title="Company & Tally (all users)">
        <div className="gk-tablewrap" style={{ maxHeight: "58vh" }}>
          <table className="gk-table">
            <thead>
              <tr>
                <th style={{ width: 280 }}>Setting</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {d?.rows.map(({ k }) => {
                const v = vals[k] ?? "";
                const isLed = ledgerKey(k) && d.ledgers.length > 0;
                const missing = isLed && !!v && !d.ledgers.includes(v);
                return (
                  <tr key={k}>
                    <td>{k}</td>
                    <td style={{ padding: 2 }}>
                      {isLed ? (
                        <select className="gk-in" value={v} onChange={(e) => setVals((o) => ({ ...o, [k]: e.target.value }))} style={{ width: "100%", color: missing ? BAD : undefined }} title="Choose the ledger from Tally's list (Bank → 'Refresh bills & ledgers from Tally' brings the latest list)">
                          <option value="">(none)</option>
                          {missing && <option value={v}>{`✖ not in Tally: ${v}`}</option>}
                          {d.ledgers.map((l) => (
                            <option key={l} value={l}>
                              {l}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input className="gk-cell" value={v} onChange={(e) => setVals((o) => ({ ...o, [k]: e.target.value }))} style={{ width: "100%" }} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Row>
          <Btn text="Test Tally connection" onClick={test} />
          <Btn text="Check ledger names" onClick={checkLedgers} tip="Compares every ledger name above (and bank / resource ledgers) with Tally" />
          <Btn text="Create missing ledgers" onClick={createLedgers} tip="Creates in Tally the ledgers the Desk needs that Tally does not have yet" />
          <Btn text="Tally check for MVC" onClick={tallyCheck} tip="Saves Tally's exact replies in one file to send to MVC when something is not read" />
          <Btn text="Change stamp / signature image…" onClick={stamp} />
          <Stretch />
          <Btn text="Save settings" kind="primary" onClick={save} />
        </Row>
      </Card>
    </Page>
  );
}

export function LogPage() {
  const { engine } = useDesk();
  const [rows, setRows] = useState<Row_[]>([]);
  useEffect(() => {
    engine.call<Row_[]>("webui.log_rows").then(setRows);
  }, [engine]);
  return (
    <Page title="Activity log" subtitle="Who did what, and when.">
      <Table cols={[["at", "When", 160, "text"], ["user", "User", 110, "text"], ["pc", "PC", 120, "text"], ["action", "Action", 120, "text"], ["detail", "Detail", 700, "text"]]} rows={rows} maxHeight="78vh" />
    </Page>
  );
}
