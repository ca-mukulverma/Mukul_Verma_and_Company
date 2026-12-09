"use client";

// Approve & Post and WhatsApp Outbox (gk/ui/billing_pages.py ApprovePage, OutboxPage)
import { useEffect, useRef, useState } from "react";
import { Area, Btn, H2, Page, PdfPreview, Row, Select, Stretch, Strip, Table, copyText, downloadFile, inr, openFile, useDesk, useSelection, type Col, type Row_ } from "../ui";

interface ARow extends Row_ {
  ok: string;
  errors: string[];
  warnings: string[];
  table: string;
  id: number;
  key: string;
  total: number;
}

const A_COLS: Col[] = [
  ["ok", "", 34, "text"],
  ["problems", "Check result", 230, "text"],
  ["customer", "Customer", 200, "text"],
  ["po", "PO", 130, "text"],
  ["total", "Total", 110, "money"],
  ["date", "Bill date", 90, "date"],
  ["taxable", "Taxable", 110, "money"],
  ["gst", "GST", 100, "money"],
  ["tds", "TDS", 90, "money"],
  ["net", "Net", 110, "money"],
  ["kind", "Type", 80, "text"],
];

export function ApprovePage() {
  const { engine, run, info, ask, results, go } = useDesk();
  const [rows, setRows] = useState<ARow[]>([]);
  const s = useSelection(rows);
  const [pdf, setPdf] = useState<string | null>(null);
  const drafts = useRef<Record<string, string>>({});

  const load = (check = false) =>
    engine.call<{ rows: ARow[]; next: string | null }>("webui.approve_list", [check]).then((r) => {
      setRows(r.rows);
      return r;
    });
  useEffect(() => {
    load().catch((e) => info("Problem", String(e?.message ?? e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cur = s.current;
  useEffect(() => {
    if (!cur) return;
    const k = cur.key;
    if (drafts.current[k]) return setPdf(drafts.current[k]);
    setPdf(null);
    engine.call<string>("webui.draft_for", [cur.table, cur.id]).then(
      (p) => {
        drafts.current[k] = p;
        setPdf(p);
      },
      () => undefined
    );
  }, [cur, engine]);

  const ok = rows.filter((r) => !r.errors.length);
  async function check() {
    const r = await run("Checking with Tally …", () => load(true));
    if (r) await info("Tally check", `Tally OK. Next invoice number: ${r.next}`);
  }
  async function openDraft() {
    if (!cur) return;
    const p = await run("Making the draft PDF …", () => engine.call<string>("webui.draft_for", [cur.table, cur.id]));
    if (p) await openFile(engine, p);
  }
  async function post() {
    const sel = s.selected.filter((r) => !r.errors.length);
    if (!sel.length) return info("Select bills", "Select one or more bills without problems (green / yellow).");
    if (!(await ask("Post to Tally", `Post ${sel.length} bill(s) totalling ₹ ${inr(sel.reduce((a, r) => a + r.total, 0))} to Tally now?`))) return;
    const res = await run("Posting to Tally …", () => engine.call<[boolean, string][]>("webui.post_invoices", [sel.map((r) => [r.table, r.id])]));
    if (res) await results("Posting result", res);
    drafts.current = {};
    await load().catch(() => undefined);
    if (res?.some(([g]) => g)) go("approve");
  }
  return (
    <Page title="Approve & Post" subtitle="Every READY bill, worked out. Tick the correct ones and post - Tally gets the sales voucher (+ TDS journal where chosen), the outbox gets the signed PDF and WhatsApp caption.">
      <div className="gk-row" style={{ alignItems: "stretch", flexWrap: "nowrap" }}>
        <div style={{ flex: 9, minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
          <Table cols={A_COLS} rows={rows} sel={s.sel} setSel={s.setSel} tint={(d) => ({ color: d.errors.length ? "#FDECEA" : d.warnings.length ? "#FFF8E1" : "#EAF6EE", col: 0 })} maxHeight="58vh" />
          {!cur ? (
            <Strip level="grey">Select a bill to see its check result here.</Strip>
          ) : cur.errors.length ? (
            <Strip level="red">{"✖ NOT READY - " + cur.errors.join(" | ") + (cur.warnings.length ? "  ⚠ " + cur.warnings.join(" | ") : "")}</Strip>
          ) : cur.warnings.length ? (
            <Strip level="amber">{"⚠ CHECK - " + cur.warnings.join(" | ")}</Strip>
          ) : (
            <Strip level="green">✔ OK - ready to post (click &apos;Check with Tally&apos; before posting)</Strip>
          )}
          <Row>
            <Btn text="Check with Tally" onClick={check} tip="Checks ledgers and the next invoice number" />
            <Btn text="Open draft PDF" onClick={openDraft} />
            <Stretch />
            <H2 style={{ margin: 0 }}>{`${ok.length} ready  •  ₹ ${inr(ok.reduce((a, r) => a + r.total, 0))}`}</H2>
            <Btn text="Post selected to Tally" kind="good" onClick={post} />
          </Row>
        </div>
        <div style={{ flex: 5, minWidth: 320, display: "flex" }}>
          <PdfPreview path={pdf} minWidth={0} />
        </div>
      </div>
    </Page>
  );
}

const O_COLS: Col[] = [
  ["shared_txt", "Shared", 70, "text"],
  ["number", "Invoice", 130, "text"],
  ["date", "Date", 90, "date"],
  ["customer", "Customer", 240, "text"],
  ["total", "Total", 115, "money"],
  ["tds", "TDS", 90, "money"],
  ["net", "Net", 110, "money"],
  ["posted_by", "Posted by", 90, "text"],
  ["tally_result", "Tally", 220, "text"],
];

export function OutboxPage() {
  const { engine, run, toast, info } = useDesk();
  const [flt, setFlt] = useState("Not shared yet");
  const [rows, setRows] = useState<Row_[]>([]);
  const [n, setN] = useState(0);
  const [cap, setCap] = useState("");
  const [pdfKey, setPdfKey] = useState(0);
  const s = useSelection(rows);
  useEffect(() => {
    engine.call<Row_[]>("webui.outbox", [flt === "Not shared yet"]).then(setRows, (e) => info("Problem", String(e?.message ?? e)));
  }, [engine, flt, n, info]);
  const cur = s.current;
  useEffect(() => setCap(String(cur?.caption ?? "")), [cur]);

  async function copyPdf() {
    const sel = s.selected.filter((r) => r.pdf_path);
    for (const r of sel) await downloadFile(engine, String(r.pdf_path));
    if (sel.length) toast(`${sel.length} PDF(s) downloaded - drag from the browser's downloads into WhatsApp`);
  }
  async function copyCap() {
    if (!s.selected.length) return;
    await copyText(s.selected.map((r) => String(r.caption ?? "")).join("\n\n"));
    toast("Caption copied");
  }
  async function mark() {
    if (!s.selected.length) return;
    await engine.call("webui.outbox_mark", [s.selected.map((r) => r.id)]);
    setN((x) => x + 1);
  }
  async function reprint() {
    if (!cur) return;
    const p = await run("Re-creating the PDF …", () => engine.call<string | null>("webui.reprint", [cur.id]));
    if (p) {
      setPdfKey((x) => x + 1);
      toast("PDF re-created");
    }
  }
  const pdf = cur?.pdf_path ? String(cur.pdf_path) : null;
  return (
    <Page title="WhatsApp Outbox" subtitle="Posted invoices. Copy the PDF and the caption, paste in the client's WhatsApp group, then mark it shared.">
      <div className="gk-row" style={{ alignItems: "stretch", flexWrap: "nowrap" }}>
        <div style={{ flex: 9, minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
          <Row>
            <Select value={flt} onChange={setFlt} options={["Not shared yet", "All invoices"]} />
          </Row>
          <Table cols={O_COLS} rows={rows} sel={s.sel} setSel={s.setSel} tint={(d) => ({ color: d.shared ? "#EAF6EE" : "#FFF8E1", col: 0 })} maxHeight="52vh" />
          <H2>Caption</H2>
          <Area value={cap} onChange={setCap} rows={3} />
          <Row>
            <Btn text="1. Copy PDF" kind="primary" onClick={copyPdf} tip="Downloads the PDF: drag it from the browser's downloads into WhatsApp" />
            <Btn text="2. Copy caption" kind="primary" onClick={copyCap} />
            <Btn text="3. Mark shared" kind="good" onClick={mark} />
            <Stretch />
            <Btn text="Open PDF" onClick={() => pdf && openFile(engine, pdf)} />
            <Btn text="Show in folder" onClick={() => pdf && downloadFile(engine, pdf)} tip="Downloads the PDF to this computer" />
            <Btn text="Re-print PDF" onClick={reprint} />
          </Row>
        </div>
        <div style={{ flex: 5, minWidth: 320, display: "flex" }}>
          <PdfPreview key={pdfKey} path={pdf} minWidth={0} />
        </div>
      </div>
    </Page>
  );
}
