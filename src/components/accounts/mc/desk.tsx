"use client";

// Mangalnath & Clump Desk in its own window (docs/ACCOUNTS.md). Built to the MVC Desk Standard
// (mvc-desk repo, mvc/core/standard.py): company bar in the company's colour with the switch, the standard menu
// (same order, names and keys as every MVC desk), the four steps inside every work screen, green / amber / red /
// grey everywhere. The engine is the mvc-desk Python code (accounts-engine/mc/mvc) running in this window.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GkEngine } from "../gudakesa/engine";
import { Area, Btn, Card, Check, CSS, DeskContext, Modal, Page, Row, Select, Stretch, Strip, Table, Text, type Col, type Desk } from "../gudakesa/ui";
import { BankPage } from "./bank";

export interface McCompany {
  code: string;
  tally_name: string;
  short: string;
  colour: string;
  bank_hint: string;
  allowed: boolean;
  gstin: string;
}
export interface McMenu {
  key: string;
  name: string;
  icon: string;
  shortcut: string;
  stepped: boolean;
  ready: boolean;
}
export interface McState {
  app: string;
  companies: McCompany[];
  current: string;
  user: string;
  menu: McMenu[];
  steps: { key: string; title: string }[];
  words: Record<string, string>;
  colours: { bg: Record<string, string>; text: Record<string, string>; word: Record<string, string> };
  notes: Record<string, string[]>;
  star: { module: string; key: string; text: string; tip: string }[];
  texts: Record<string, { bring_in: string; check: string; post: string; report: string }>;
  ask_company_at_start: boolean;
  // the client's person for Suspense questions, contacts (name, phone, what for), points for later, sheet modules
  contact?: string;
  contacts?: [string, string, string][];
  future?: string[];
  entry_modules?: string[];
  tally_names?: Record<string, string>;
  books_from?: Record<string, string>;
}
export interface McTally {
  state: "loaded" | "not_loaded" | "no_tally";
  text: string;
  loaded: string[];
}
type Me = { id: string; name: string; email: string; role: "admin" | "reviewer" | "staff" };

export interface Mc {
  engine: GkEngine;
  st: McState;
  setSt: (s: McState) => void;
  company: McCompany;
  tally: McTally | null;
  checkTally: () => void;
  go: (page: string) => void;
  n: number;
}
export const McContext = React.createContext<Mc | null>(null);

// One desk on the MVC Desk Standard: which engine worker and data it uses, its words, and the screens it adds.
// Mangalnath & Clump and Advitiya Imaging are both this window with their own config.
export interface DeskConfig {
  code: string;
  worker: string;
  meApi: string;
  title: string;
  subtitle: string;
  extVersion: string;
  controlCentre: React.ReactNode;
  pages?: Record<string, React.ComponentType>;
  homeExtra?: React.ComponentType<{ company: HomeCompany }>;
  homeFoot?: React.ComponentType;
  settingsExtra?: React.ComponentType;
}
const MC_CONFIG: DeskConfig = {
  code: "mc",
  worker: "/accounts/mc/mc-worker.mjs",
  meApi: "/api/accounts/mc/me",
  title: "Mangalnath & Clump Desk",
  subtitle: "Shri Mangalnath Constructions · Clump & Coppice Pvt Ltd · by MVC & Company",
  extVersion: "1.7.0",
  controlCentre: (
    <>
      Each company is its own Control Centre client: Admin → Control Centre → Clients → Add: code MC_SMC (Shri Mangalnath Constructions) and MC_CNC (Clump &amp; Coppice), app &quot;Mangalnath &amp; Clump Desk&quot;. No key is needed in this window.
    </>
  ),
};
const ConfigContext = React.createContext<DeskConfig>(MC_CONFIG);
export const useDeskConfig = () => React.useContext(ConfigContext);
export function useMc() {
  const m = React.useContext(McContext);
  if (!m) throw new Error("outside the desk");
  return m;
}

const EMPTY_TEXT = { BUTTONS: {}, WORDS: {} };

export function McDesk() {
  return <StandardDesk cfg={MC_CONFIG} />;
}

export function StandardDesk({ cfg }: { cfg: DeskConfig }) {
  const engine = useMemo(() => (typeof window === "undefined" ? null : new GkEngine(cfg.worker)), [cfg.worker]);
  const [me, setMe] = useState<Me | null>(null);
  const [st, setSt] = useState<McState | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(`Opening ${cfg.title} …`);

  useEffect(() => {
    if (!engine) return;
    engine.onProgress = (t) => t && setLoading(t);
    (async () => {
      const r = await fetch(cfg.meApi, { cache: "no-store" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Not allowed");
      const who: Me = await r.json();
      setMe(who);
      const s = (await engine.start(window.location.origin, { login: who.email, name: who.name, role: who.role })) as unknown as McState;
      setSt(s);
    })().catch((e) => setError(String(e?.message ?? e)));
  }, [engine, cfg.meApi]);

  if (error)
    return (
      <div style={{ padding: 40, fontFamily: "Segoe UI, Arial", maxWidth: 760 }}>
        <h2>{cfg.title} could not open</h2>
        <p style={{ color: "#B3261E", whiteSpace: "pre-wrap" }}>{error}</p>
        <p style={{ color: "#6B7280" }}>Use Google Chrome (version 137 or later). Close this window and open it again from Accounts. If it still fails, send this message to MVC.</p>
      </div>
    );
  if (!st || !engine || !me)
    return (
      <div style={{ height: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#13284B", color: "white", fontFamily: "Segoe UI, Arial", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 26, fontWeight: 700 }}>{cfg.title}</div>
        <div style={{ color: "#8FA6CC" }}>{cfg.subtitle}</div>
        <div style={{ marginTop: 20 }}>{loading}</div>
        <div style={{ color: "#8FA6CC", fontSize: 12, maxWidth: 520, textAlign: "center" }}>The first opening on a computer loads the engine and takes a minute; after that it opens in seconds.</div>
      </div>
    );
  return (
    <ConfigContext.Provider value={cfg}>
      <Window engine={engine} me={me} st={st} setSt={setSt} />
    </ConfigContext.Provider>
  );
}

function Window({ engine, me, st, setSt }: { engine: GkEngine; me: Me; st: McState; setSt: (s: McState) => void }) {
  const cfg = useDeskConfig();
  const [page, setPage] = useState("home");
  const [n, setN] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [toastText, setToast] = useState("");
  const [modals, setModals] = useState<{ id: number; node: React.ReactNode }[]>([]);
  const [tally, setTally] = useState<McTally | null>(null);
  const [flash, setFlash] = useState(false);
  const pending = useRef<string | null>(null);
  const seq = useRef(0);
  engine.onProgress = (t) => setProgress(t);
  const openCode = st.current; // the open company's code (not a React ref)
  const company = st.companies.find((c) => c.code === openCode) ?? st.companies[0];

  const dialog = useCallback(<T,>(render: (close: (v: T | null) => void) => React.ReactNode) => {
    return new Promise<T | null>((resolve) => {
      const id = ++seq.current;
      const close = (v: T | null) => {
        setModals((m) => m.filter((x) => x.id !== id));
        resolve(v);
      };
      setModals((m) => [...m, { id, node: render(close) }]);
    });
  }, []);
  const toast = useCallback((t: string) => {
    setToast(t);
    setTimeout(() => setToast(""), 2800);
  }, []);
  const info = useCallback(
    (title: string, body: string) =>
      dialog<boolean>((close) => (
        <Modal title={title} width={620} foot={<Btn text="OK" kind="primary" onClick={() => close(true)} />}>
          <div style={{ whiteSpace: "pre-wrap" }}>{body}</div>
        </Modal>
      )).then(() => undefined),
    [dialog]
  );
  const ask = useCallback(
    (title: string, body: string) =>
      dialog<boolean>((close) => (
        <Modal title={title} width={620} foot={[<Btn key="n" text="No" onClick={() => close(false)} />, <Btn key="y" text="Yes" kind="primary" onClick={() => close(true)} />]}>
          <div style={{ whiteSpace: "pre-wrap" }}>{body}</div>
        </Modal>
      )).then((v) => !!v),
    [dialog]
  );
  const prompt = useCallback(
    (title: string, body: string, value = "", opts: { password?: boolean; multiline?: boolean } = {}) =>
      dialog<string>((close) => <PromptBox title={title} body={body} value={value} opts={opts} close={close} />),
    [dialog]
  );
  const choose = useCallback(
    (title: string, body: string, options: string[], value?: string) =>
      dialog<string>((close) => <ChooseBox title={title} body={body} options={options} value={value ?? options[0]} close={close} />),
    [dialog]
  );
  const results = useCallback(
    (title: string, lines: [boolean, string][]) =>
      dialog<boolean>((close) => (
        <Modal title={title} width={720} foot={<Btn text="Close" kind="primary" onClick={() => close(true)} />}>
          {lines.map(([g, m], i) => (
            <div key={i}>
              <span style={{ color: g ? "#2E7D5B" : "#B3261E" }}>{g ? "✓" : "✖"}</span> {m}
            </div>
          ))}
        </Modal>
      )).then(() => undefined),
    [dialog]
  );
  const run = useCallback(
    async <T,>(title: string, fn: () => Promise<T>, opts: { onFail?: (e: string) => boolean | void } = {}) => {
      setBusy(title);
      setProgress("");
      try {
        return await fn();
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        if (!opts.onFail?.(msg)) await info("Could not finish", msg);
        return undefined;
      } finally {
        setBusy(null);
        setProgress("");
      }
    },
    [info]
  );
  const go = useCallback((k: string) => {
    setPage(k);
    setN((x) => x + 1);
  }, []);

  const checkTally = useCallback(() => {
    engine
      .call<McTally>("tally_status")
      .then(setTally)
      .catch(() => setTally({ state: "no_tally", text: "Tally not open", loaded: [] }));
  }, [engine]);
  useEffect(() => {
    const t0 = setTimeout(checkTally, 300);
    const t = setInterval(checkTally, 30_000);
    return () => {
      clearTimeout(t0);
      clearInterval(t);
    };
  }, [checkTally, openCode]);

  // Standard part 2: Ctrl+1 … Ctrl+9 by the menu's own keys, F5 = Refresh from Tally
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
        const m = st.menu.find((x) => x.shortcut === `Ctrl+${e.key}`);
        if (m) {
          e.preventDefault();
          go(m.key);
        }
      } else if (e.key === "F5") {
        e.preventDefault();
        checkTally();
        go(page);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, page, st.menu, checkTally]);

  useEffect(() => {
    document.title = `${st.app} — ${company.tally_name}`;
  }, [st.app, company.tally_name]);

  // Company switch (Standard): asks when work is unposted; never while posting; flash; lands on Home
  const switchTo = useCallback(
    async (code: string) => {
      if (code === openCode) return true;
      if (busy) {
        await info("Switch company", "Please wait until the work in hand has finished.");
        return false;
      }
      const open = await engine.call<number>("unposted");
      if (open && !(await ask("Switch company", `You have ${open} unposted entries in ${company.tally_name}.\nThey will be kept as drafts of that company.\n\nSwitch anyway?`))) return false;
      const s = await run("Switching company …", () => engine.call<McState>("switch", [code]));
      if (!s) return false;
      setSt(s);
      setTally(null);
      setFlash(true);
      setTimeout(() => setFlash(false), 1100);
      go("home");
      return true;
    },
    [openCode, busy, engine, ask, info, run, company.tally_name, setSt, go]
  );
  const chooseCompany = useCallback(async () => {
    const allowed = st.companies.filter((c) => c.allowed);
    const code = await dialog<string>((close) => (
      <Modal title="Switch company" width={520} foot={<Btn text="Cancel" onClick={() => close(null)} />}>
        <div className="gk-h2">Which company do you want to work in?</div>
        {allowed.map((c) => (
          <button key={c.code} type="button" onClick={() => close(c.code)} style={{ background: c.colour, color: "white", fontWeight: 700, padding: 14, border: "none", borderRadius: 8, cursor: "pointer", fontSize: 15 }}>
            {c.code === openCode ? "✓  " : ""}
            {c.tally_name}
          </button>
        ))}
      </Modal>
    ));
    if (code) await switchTo(code);
  }, [st.companies, openCode, dialog, switchTo]);

  const desk: Desk = {
    engine,
    user: { login: me.email, name: me.name, role: me.role },
    lang: "en",
    text: EMPTY_TEXT,
    go,
    page,
    run,
    info,
    ask,
    prompt,
    choose,
    results,
    toast,
    dialog,
    pending,
    settings: {},
    reloadSettings: async () => undefined,
    isAdmin: me.role === "admin",
    isReviewer: me.role !== "staff",
  };
  const mc: Mc = { engine, st, setSt, company, tally, checkTally, go, n };
  const colour = company.colour;
  const css = `${CSS}
.gk-side { background: ${shade(colour, -0.55)}; }
.gk-nav:hover { background: ${shade(colour, -0.35)}; }
.gk-nav.on { background: ${colour}; }
.gk-btn.primary, .mc-post { background: ${colour}; color: white; border: none; font-weight: 700; }
.gk-tab.on { color: ${colour}; border-bottom-color: ${colour}; }
.gk-in:focus { border-color: ${colour}; }
.mc-top { background: ${colour}; color: white; display: flex; align-items: center; gap: 14px; padding: 10px 18px; }
.mc-star { color: #8A5300; border-color: #E8C98F; font-weight: 600; }`;
  const allowedCount = st.companies.filter((c) => c.allowed).length;
  const pageEl = (() => {
    const m = st.menu.find((x) => x.key === page) ?? st.menu[0];
    const Own = cfg.pages?.[m.key];
    if (Own) return <Own key={`${m.key}${n}${st.current}`} />;
    if (m.key === "home") return <HomePage key={`home${n}${st.current}`} switchTo={switchTo} />;
    if (m.key === "bank") return <BankPage key={`bank${n}${st.current}`} />;
    if (m.key === "settings") return <SettingsPage key={`set${n}`} />;
    if (m.key === "log") return <LogPage key={`log${n}`} />;
    if (m.key === "reports") return <ReportsPage key={`rep${n}`} />;
    if (m.stepped) return <BuildingModule key={`${m.key}${n}`} m={m} />;
    return <PlainPage key={`${m.key}${n}`} m={m} />;
  })();

  return (
    <DeskContext.Provider value={desk}>
      <McContext.Provider value={mc}>
        <style>{css}</style>
        <div className="gk" style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
          <div className="mc-top">
            <span style={{ fontSize: 18 }}>■</span>
            <span style={{ fontWeight: 700, fontSize: 17 }}>{company.tally_name}</span>
            <span style={{ opacity: 0.85 }}>{company.gstin ? `GSTIN ${company.gstin}` : ""}</span>
            <span className="gk-stretch" />
            <span
              title={tally ? (tally.state === "no_tally" ? `Tally is not answering. Open this window on the MVC PC (Chrome with the MV Company Tally extension ${cfg.extVersion}).` : `Open in Tally now: ${tally.loaded.join(", ") || "no company"}`) : ""}
              style={{ background: tally?.state === "loaded" ? "rgba(255,255,255,.18)" : "#B3261E", borderRadius: 8, padding: "3px 10px", fontWeight: tally?.state === "loaded" ? 400 : 700 }}
            >
              {tally ? tally.text : "Tally: checking …"}
            </span>
            {allowedCount > 1 && (
              <button type="button" onClick={chooseCompany} style={{ background: "white", color: colour, border: "none", borderRadius: 8, padding: "7px 14px", fontWeight: 700, cursor: "pointer" }}>
                {st.words.switch} ▾
              </button>
            )}
          </div>
          <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
            <div className="gk-side">
              <div className="gk-brand">{st.app}</div>
              <div className="gk-brandsub">MVC &amp; Company · {me.name}</div>
              <div style={{ overflow: "auto", flex: 1 }}>
                {st.menu.map((m) => (
                  <button key={m.key} type="button" className={`gk-nav ${page === m.key ? "on" : ""}`} onClick={() => go(m.key)} title={m.shortcut}>
                    {m.icon}&nbsp;&nbsp;&nbsp;{m.name}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ flex: 1, overflow: "auto", position: "relative" }}>{pageEl}</div>
          </div>
          {flash && (
            <div style={{ position: "fixed", inset: 0, background: colour, color: "white", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 34, fontWeight: 800, zIndex: 80 }}>
              {company.tally_name}
            </div>
          )}
          {busy && (
            <div className="gk-modal-bg">
              <div className="gk-card" style={{ minWidth: 420 }}>
                <div className="gk-h2">Please wait</div>
                <div>{busy}</div>
                <div className="gk-muted">{progress}</div>
              </div>
            </div>
          )}
          {modals.map((m) => (
            <React.Fragment key={m.id}>{m.node}</React.Fragment>
          ))}
          {toastText && <div className="gk-toast">{toastText}</div>}
        </div>
      </McContext.Provider>
    </DeskContext.Provider>
  );
}

// a colour made darker (amount < 0) for the menu
function shade(hex: string, amount: number) {
  const n = parseInt(hex.replace("#", ""), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v * (1 + amount))));
  const r = f((n >> 16) & 255),
    g = f((n >> 8) & 255),
    b = f(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function PromptBox({ title, body, value, opts, close }: { title: string; body: string; value: string; opts: { password?: boolean; multiline?: boolean }; close: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  return (
    <Modal title={title} width={560} foot={[<Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="o" text="OK" kind="primary" onClick={() => close(v)} />]}>
      <div style={{ whiteSpace: "pre-wrap" }}>{body}</div>
      {opts.multiline ? <Area value={v} onChange={setV} rows={5} /> : <Text value={v} onChange={setV} password={opts.password} width="100%" />}
    </Modal>
  );
}
function ChooseBox({ title, body, options, value, close }: { title: string; body: string; options: string[]; value: string; close: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  return (
    <Modal title={title} width={560} foot={[<Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="o" text="OK" kind="primary" onClick={() => close(v)} />]}>
      <div style={{ whiteSpace: "pre-wrap" }}>{body}</div>
      <Select value={v} onChange={setV} options={options} width="100%" />
    </Modal>
  );
}

// ─── Home (Standard part 9): both companies, read-only; an item opens in ITS company ──────────────────────────
export interface HomeCompany {
  code: string;
  name: string;
  colour: string;
  current: boolean;
  strip: { key: string; name: string; status: string }[];
  todo: { i: number; text: string; module: string; module_name: string; due: string; status: string }[];
  unposted: number;
  pending?: { module: string; module_name: string; text: string; upto: string; posted_upto: string; done: boolean }[];
}
function HomePage({ switchTo }: { switchTo: (code: string) => Promise<boolean> }) {
  const { engine, st, company, go } = useMc();
  const cfg = useDeskConfig();
  const Extra = cfg.homeExtra;
  const Foot = cfg.homeFoot;
  const [data, setData] = useState<HomeCompany[] | null>(null);
  const load = useCallback(() => engine.call<HomeCompany[]>("home").then(setData), [engine]);
  useEffect(() => {
    load().catch(() => setData([]));
  }, [load]);
  const open = async (code: string, key: string) => {
    if (await switchTo(code)) go(key);
  };
  const done = async (code: string, i: number, on: boolean) => {
    await engine.call("mark_done", [code, i, on]);
    load();
  };
  return (
    <Page title="Home" subtitle={st.companies.length > 1 ? `Working in ${company.tally_name}. Both companies are shown; click Open to work on an item in its company.` : `Working in ${company.tally_name}.`}>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(1, data?.length ?? 1)}, minmax(0, 1fr))`, gap: 14 }}>
        {(data ?? []).map((c) => (
          <Card key={c.code}>
            <div className="gk-h2" style={{ color: c.colour }}>
              {c.current ? "● " : ""}
              {c.name}
            </div>
            <Row>
              {c.strip.map((s) => (
                <span key={s.key} style={{ background: st.colours.bg[s.status], color: st.colours.text[s.status], borderRadius: 8, padding: "2px 8px" }}>
                  {s.name}
                </span>
              ))}
            </Row>
            {c.unposted > 0 && <Strip level="amber">{c.unposted} entries waiting to be checked / posted</Strip>}
            {c.todo.length === 0 && <span className="gk-muted">Nothing due right now.</span>}
            {c.todo.map((t) => (
              <div key={t.i} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span style={{ color: st.colours.text[t.status], fontSize: 16 }}>●</span>
                <div style={{ flex: 1 }}>
                  {t.text}
                  <div className="gk-muted" style={{ fontSize: 12 }}>
                    due {t.due} · {t.module_name}
                  </div>
                </div>
                <Btn text="Open" onClick={() => open(c.code, t.module)} />
                <Btn text={t.status === "green" ? "Undo" : "Done ✓"} onClick={() => done(c.code, t.i, t.status !== "green")} />
              </div>
            ))}
            {Extra && <Extra company={c} />}
          </Card>
        ))}
      </div>
      {Foot && <Foot />}
    </Page>
  );
}

// ─── the standard frame for a work screen that is still being built (menu final from day one) ──────────────
export function StepTabs({ value, onChange }: { value: string; onChange: (k: string) => void }) {
  const { st } = useMc();
  return (
    <div className="gk-tabs">
      {st.steps.map((s) => (
        <button key={s.key} type="button" className={`gk-tab ${value === s.key ? "on" : ""}`} onClick={() => onChange(s.key)}>
          {s.title}
        </button>
      ))}
    </div>
  );
}
function BuildingModule({ m }: { m: McMenu }) {
  const { st, company } = useMc();
  const [step, setStep] = useState("bring_in");
  const t = st.texts[m.key];
  return (
    <Page title={m.name} subtitle={`${company.tally_name} · ${m.name}`}>
      <StepTabs value={step} onChange={setStep} />
      <Card title="This part is being built">
        <span className="gk-muted" style={{ whiteSpace: "pre-line" }}>
          {t ? `① ${t.bring_in}\n② ${t.check}\n③ ${t.post}\n④ ${t.report}` : "The screen is in place so the menu is final; its work comes in a later release."}
        </span>
      </Card>
    </Page>
  );
}
function PlainPage({ m }: { m: McMenu }) {
  const { company } = useMc();
  return (
    <Page title={m.name} subtitle={company.tally_name}>
      <Card title="This part is being built">
        <span className="gk-muted">The screen is in place so the menu is final; its content comes in a later release.</span>
      </Card>
    </Page>
  );
}
function ReportsPage() {
  const { company, go } = useMc();
  return (
    <Page title="Reports & Send" subtitle={company.tally_name}>
      <Card title="Suspense list for the client">
        <span className="gk-muted">Made from Bank → ④ Report / Send: Excel and PDF with the standard file name, or the phone link.</span>
        <Row>
          <Btn text="Open Bank → ④ Report / Send" kind="primary" onClick={() => go("bank")} />
        </Row>
      </Card>
    </Page>
  );
}

// ─── Settings ───────────────────────────────────────────────────────────────
function SettingsPage() {
  const { engine, st, setSt, checkTally, tally } = useMc();
  const cfg = useDeskConfig();
  const Extra = cfg.settingsExtra;
  const { run, info } = React.useContext(DeskContext)!;
  const [infoRows, setInfo] = useState<Record<string, { gstin: string; banks: { ledger: string; account: string }[]; refreshed_at: string | null }> | null>(null);
  const load = useCallback(() => engine.call<typeof infoRows>("company_info").then(setInfo), [engine]);
  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);
  return (
    <Page title="Settings" subtitle="Tally link and company details.">
      <Card title="Tally">
        <span className="gk-muted">
          Tally is reached through the MV Company Tally extension ({cfg.extVersion} or later) in Chrome on the PC where TallyPrime runs. Open in Tally now: {tally ? tally.loaded.join(", ") || "no company" : "…"}
        </span>
        <Row>
          <Btn text="Check Tally now" onClick={checkTally} />
          <Btn
            text="Read company details from Tally"
            kind="primary"
            onClick={async () => {
              const r = await run("Reading company details from Tally …", () => engine.call<{ result: Record<string, string> }>("read_facts"));
              if (r) {
                await info("Company details", Object.entries(r.result).map(([k, v]) => `${k}: ${v}`).join("\n"));
                load();
                setSt(await engine.call("state"));
              }
            }}
          />
        </Row>
      </Card>
      <Card title="Company details read from Tally (used to check every file brought in)">
        {st.companies.map((c) => {
          const i = infoRows?.[c.code];
          return (
            <div key={c.code} style={{ marginBottom: 8 }}>
              <b style={{ color: c.colour }}>{c.tally_name}</b>
              <div>GSTIN: {i?.gstin || "not read yet"}</div>
              <div>Bank ledgers: {i?.banks?.length ? i.banks.map((b) => (b.account ? `${b.ledger} (…${b.account.slice(-4)})` : b.ledger)).join(", ") : "none read yet"}</div>
              <div className="gk-muted">Read on: {i?.refreshed_at ?? "never"}</div>
            </div>
          );
        })}
      </Card>
      <Card title="Suspense phone link (MV Company app)">
        <span className="gk-muted">{cfg.controlCentre}</span>
      </Card>
      {Extra && <Extra />}
      {st.companies.length > 1 && (
      <Card title="When the window opens">
        <Check
          checked={st.ask_company_at_start}
          label="Ask which company every time (otherwise the last company used opens)"
          onChange={async (v) => {
            await engine.call("set_option", ["ask_company_at_start", v]);
            setSt({ ...st, ask_company_at_start: v });
          }}
        />
      </Card>
      )}
    </Page>
  );
}

// ─── Activity log ───────────────────────────────────────────────────────────
const LOG_COLS: Col[] = [
  ["at", "When", 150, "text"],
  ["user", "Who", 110, "text"],
  ["company", "Company", 80, "text"],
  ["module", "Screen", 90, "text"],
  ["action", "What", 200, "text"],
  ["tally_ref", "Tally ref", 80, "text"],
  ["detail", "Detail", 420, "text"],
];
function LogPage() {
  const { engine, st } = useMc();
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  useEffect(() => {
    engine.call<Record<string, unknown>[]>("log_rows", [all]).then(setRows).catch(() => setRows([]));
  }, [engine, all]);
  return (
    <Page title={st.words.log} subtitle="Everything done in this desk: who, which company, what, and the Tally reference. Newest first.">
      <Row>
        <Select value={all ? "all" : "this"} onChange={(v) => setAll(v === "all")} options={["this", "all"]} labels={{ this: "This company only", all: "All companies" }} width={220} />
        <Stretch />
      </Row>
      <Table cols={LOG_COLS} rows={rows} maxHeight="70vh" />
    </Page>
  );
}
