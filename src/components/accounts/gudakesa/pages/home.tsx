"use client";

// Home (gk/ui/billing_pages.py HomePage)
import { ACCENT, ACCENT2, BarChart, Btn, Card, Page, Stat, Table, WARN, inr, useAsync, useDesk } from "../ui";

interface HomeData {
  hello: string;
  orders_ready: number;
  orders_draft: number;
  days_ready: number;
  month_invoices: number;
  month_total: number;
  month_taxable: number;
  not_shared: number;
  bank_pending: number;
  purch_pending: number;
  todo: { text: string; target: string; level: "red" | "amber" | "normal" }[];
  chart: [string, number][];
  recent: Record<string, unknown>[];
}

const COLORS = { red: "#B3261E", amber: "#B26A00", normal: "#111827" };

export function HomePage() {
  const { engine, go } = useDesk();
  const [d] = useAsync(() => engine.call<HomeData>("webui.home"), []);
  const head = (
    <div className="gk-row">
      <Btn text="Read PO with Claude" kind="primary" onClick={() => go("billing", "claude-po")} />
      <Btn text="+ Type an order" onClick={() => go("billing", "new-order")} />
      <Btn text="+ Resource days" onClick={() => go("billing", "new-days")} />
      <Btn text="Import bank statement" onClick={() => go("bank", "import")} />
      <Btn text="Read Atlassian / Figma invoice" onClick={() => go("purchases", "import")} />
    </div>
  );
  return (
    <Page title={d?.hello ?? "Good day"} subtitle="Everything that needs attention today, in one place." head={head}>
      <div className="gk-row" style={{ alignItems: "stretch", flexWrap: "wrap" }}>
        <Stat title="Ready to post" value={d ? String(d.orders_ready + d.days_ready) : "-"} sub={d ? `${d.orders_draft} order(s) still in draft` : ""} color={ACCENT} onClick={() => go("approve")} />
        <Stat
          title="Billed this month"
          value={d ? inr(d.month_total).split(".")[0] : "-"}
          sub={d ? `${d.month_invoices} invoice(s), taxable ${inr(d.month_taxable).split(".")[0]}` : ""}
          color={ACCENT2}
          onClick={() => go("outbox")}
        />
        <Stat title="Not yet shared on WhatsApp" value={d ? String(d.not_shared) : "-"} sub="PDF + caption waiting in the outbox" color={WARN} onClick={() => go("outbox")} />
        <Stat title="Bank lines to clear" value={d ? String(d.bank_pending) : "-"} sub="statement lines not yet in Tally" color="#6D28D9" onClick={() => go("bank")} />
        <Stat title="Purchases to post" value={d ? String(d.purch_pending) : "-"} sub="vendor invoices in draft" color="#0F766E" onClick={() => go("purchases")} />
      </div>
      <div className="gk-row" style={{ alignItems: "stretch", flexWrap: "nowrap" }}>
        <Card title="To do - click a line to open it  (red = now, amber = soon)" style={{ flex: 2, minWidth: 0 }}>
          <div style={{ maxHeight: 340, overflow: "auto" }}>
            {d?.todo.map((t, i) => (
              <div key={i} className="gk-list-item" style={{ color: COLORS[t.level] }} title={t.target ? "Click to open" : ""} onClick={() => t.target && go(t.target)}>
                {(t.level === "normal" ? "•  " : "●  ") + t.text + (t.target ? "   ›" : "")}
              </div>
            ))}
            {d && !d.todo.length && <div className="gk-list-item">✔  Nothing pending. Well done!</div>}
          </div>
        </Card>
        <Card style={{ flex: 3, minWidth: 0 }}>
          <BarChart title="Sales billed through Gudakesa Desk (taxable, by month)" data={d?.chart ?? []} />
        </Card>
      </div>
      <Card title="Recent activity">
        <Table
          cols={[
            ["at", "When", 150, "text"],
            ["user", "Who", 110, "text"],
            ["action", "What", 120, "text"],
            ["detail", "Detail", 400, "text"],
          ]}
          rows={d?.recent ?? []}
          maxHeight={340}
        />
      </Card>
    </Page>
  );
}
