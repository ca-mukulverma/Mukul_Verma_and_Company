"use client";

// Gudakesa Desk in its own window (docs/ACCOUNTS.md): the desktop app's main
// window (gk/app.py) – the dark menu on the left with the same 19 screens,
// Tally status, Ctrl+1…9, F5, English / Hinglish – and the same screens.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GkEngine } from "./engine";
import { Btn, CSS, DeskContext, Modal, Text, Area, Select, type Desk, type UiText, Strip } from "./ui";
import { PAGES } from "./pages";

export const NAV: [string, string][] = [
  ["home", "⌂   Home"],
  ["inbox", "⇲   WhatsApp inbox"],
  ["billing", "✎   Billing"],
  ["approve", "✔   Approve & Post"],
  ["outbox", "✉   WhatsApp Outbox"],
  ["bank", "₹   Bank"],
  ["suspense", "?   Suspense"],
  ["purchases", "⇩   Purchases & RCM"],
  ["payroll", "☺   Payroll"],
  ["gst", "%   GST working"],
  ["tds", "§   TDS working"],
  ["checks", "✓   Daily check"],
  ["close", "▣   Month close"],
  ["mis", "▤   MIS"],
  ["masters", "☰   Masters"],
  ["rules", "⚖   Rules (rates)"],
  ["settings", "⚙   Settings"],
  ["log", "⏱   Activity log"],
  ["admin", "⚿   Users & admin"],
];

type Me = { id: string; name: string; email: string; role: "admin" | "reviewer" | "staff" };

export function GudakesaDesk() {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState("Opening Gudakesa Desk …");
  const [ready, setReady] = useState(false);
  const engine = useMemo(() => (typeof window === "undefined" ? null : new GkEngine()), []);
  const [text, setText] = useState<UiText>({ BUTTONS: {}, WORDS: {} });
  const [settings, setSettings] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!engine) return;
    engine.onProgress = (t) => t && setLoading(t);
    (async () => {
      const r = await fetch("/api/accounts/gudakesa/me", { cache: "no-store" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Not allowed");
      const who: Me = await r.json();
      setMe(who);
      await engine.start(window.location.origin, { login: who.email, name: who.name, role: who.role });
      setText(await engine.call<UiText>("webui.ui_text"));
      setSettings(await engine.call<Record<string, string>>("webui.settings"));
      setReady(true);
    })().catch((e) => setError(String(e?.message ?? e)));
  }, [engine]);

  if (error)
    return (
      <div style={{ padding: 40, fontFamily: "Segoe UI, Arial", maxWidth: 760 }}>
        <h2>Gudakesa Desk could not open</h2>
        <p style={{ color: "#B3261E", whiteSpace: "pre-wrap" }}>{error}</p>
        <p style={{ color: "#6B7280" }}>Use Google Chrome (version 137 or later). Close this window and open it again from Accounts. If it still fails, send this message to MVC.</p>
      </div>
    );
  if (!ready || !engine || !me)
    return (
      <div style={{ height: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#13284B", color: "white", fontFamily: "Segoe UI, Arial", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 26, fontWeight: 700 }}>Gudakesa Desk</div>
        <div style={{ color: "#8FA6CC" }}>Gudakesa Technologies Pvt Ltd · by MVC &amp; Company</div>
        <div style={{ marginTop: 20 }}>{loading}</div>
        <div style={{ color: "#8FA6CC", fontSize: 12, maxWidth: 520, textAlign: "center" }}>The first opening on a computer loads the engine (about 30 MB) and takes a minute; after that it opens in seconds.</div>
      </div>
    );
  return <Window engine={engine} me={me} text={text} settings={settings} setSettings={setSettings} />;
}

interface Pending {
  id: number;
  node: React.ReactNode;
}

function Window({ engine, me, text, settings, setSettings }: { engine: GkEngine; me: Me; text: UiText; settings: Record<string, string>; setSettings: (s: Record<string, string>) => void }) {
  const [page, setPage] = useState("home");
  const [n, setN] = useState(0); // F5 / reopen = refresh
  const [lang, setLang] = useState<"en" | "hi">(() => (typeof localStorage !== "undefined" && localStorage.getItem("gk-lang") === "hi" ? "hi" : "en"));
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [toastText, setToast] = useState("");
  const [modals, setModals] = useState<Pending[]>([]);
  const [status, setStatus] = useState<{ tally: boolean; test: boolean; company: string }>({ tally: false, test: false, company: "" });
  const pending = useRef<string | null>(null);
  const seq = useRef(0);

  engine.onProgress = (t) => setProgress(t);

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
    (title: string, body: string, options: string[], value?: string) => dialog<string>((close) => <ChooseBox title={title} body={body} options={options} value={value ?? options[0]} close={close} />),
    [dialog]
  );
  const results = useCallback(
    (title: string, lines: [boolean, string][]) =>
      dialog<boolean>((close) => {
        const ok = lines.filter(([g]) => g).length;
        return (
          <Modal title={title} width={720} foot={<Btn text="Close" kind="primary" onClick={() => close(true)} />}>
            <h2 className="gk-h2">
              {ok} done, {lines.length - ok} not done
            </h2>
            <div style={{ background: "white", border: "1px solid #E3E8F0", borderRadius: 8, padding: 10, maxHeight: 420, overflow: "auto" }}>
              {lines.map(([g, m], i) => (
                <div key={i}>
                  <span style={{ color: g ? "#2E7D5B" : "#B3261E" }}>{g ? "✔" : "✖"}</span> {m}
                </div>
              ))}
            </div>
          </Modal>
        );
      }).then(() => undefined),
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

  const reloadSettings = useCallback(async () => setSettings(await engine.call<Record<string, string>>("webui.settings")), [engine, setSettings]);

  const go = useCallback(
    (k: string, then?: string) => {
      pending.current = then ?? null;
      setPage(k);
      setN((x) => x + 1);
      engine.refresh().catch(() => undefined);
    },
    [engine]
  );

  // Tally status every 30 seconds (gk/app.py tally_status)
  useEffect(() => {
    let gone = false;
    const tick = () =>
      engine
        .call<{ tally: boolean; test: boolean; company: string }>("webui.status")
        .then((s) => !gone && setStatus(s))
        .catch(() => undefined);
    const t0 = setTimeout(tick, 400);
    const t = setInterval(tick, 30_000);
    return () => {
      gone = true;
      clearTimeout(t0);
      clearInterval(t);
    };
  }, [engine]);

  // once a day: monthly drafts, the suspense message, the daily check, MIS, bank memory (gk/app.py daily_jobs);
  // the Control Centre slots (rules, 19:00 report) while the window is open
  useEffect(() => {
    const t = setTimeout(() => engine.call("webui.daily_jobs").catch(() => undefined), 8000);
    const c = setInterval(() => engine.call("webui.central_tick").catch(() => undefined), 60_000);
    return () => {
      clearTimeout(t);
      clearInterval(c);
    };
  }, [engine]);

  useEffect(() => {
    document.title = (status.test ? "[TEST COPY]  " : "") + `Gudakesa Desk  -  ${settings["Company Name"] ?? ""}`;
  }, [status.test, settings]);

  // keyboard: Ctrl+1 … Ctrl+9 open the first nine screens, F5 reloads the screen
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        go(NAV[Number(e.key) - 1][0]);
      } else if (e.key === "F5") {
        e.preventDefault();
        go(page);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, page]);

  // help shown when the mouse rests on a button
  const desk: Desk = {
    engine,
    user: { login: me.email, name: me.name, role: me.role },
    lang,
    text,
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
    settings,
    reloadSettings,
    isAdmin: me.role === "admin",
    isReviewer: me.role === "admin" || me.role === "reviewer",
  };
  const P = PAGES[page];
  const tw = (en: string) => (lang === "hi" ? (text.BUTTONS[en]?.[0] ?? en) : en);
  const tip = (en: string) => text.BUTTONS[en]?.[lang === "hi" ? 2 : 1] ?? "";
  return (
    <DeskContext.Provider value={desk}>
      <style>{CSS}</style>
      <div className="gk" style={{ display: "flex", height: "100vh", overflow: "hidden" }}>
        <div className="gk-side">
          <div className="gk-brand">Gudakesa Desk</div>
          <div className="gk-brandsub">{"Gudakesa Technologies Pvt Ltd\nby MVC & Company"}</div>
          {status.test && <div style={{ background: "#B3261E", color: "white", fontWeight: 700, padding: "6px 14px", whiteSpace: "pre-line" }}>{`TEST COPY\n${status.company}`}</div>}
          <div style={{ flex: 1, overflow: "auto" }}>
            {NAV.map(([k, label], i) => (
              <button key={k} type="button" className={`gk-nav ${page === k ? "on" : ""}`} onClick={() => go(k)} title={tip(label) + (i < 9 ? `  (Ctrl+${i + 1})` : "")} style={{ whiteSpace: "pre" }}>
                {tw(label)}
              </button>
            ))}
          </div>
          <div className="gk-brandsub" style={{ color: status.tally ? "#7EE2A8" : "#F2B8B5", minHeight: 44, paddingBottom: 8 }}>
            {(status.tally ? "●  Tally connected" : "○  Tally not reachable") + "\nData: MVC portal (R2)"}
          </div>
          <div className="gk-brandsub" style={{ paddingBottom: 4 }}>
            {`v${settings._version ?? ""}  •  ${me.name}  (${me.role})`}
          </div>
          <button
            type="button"
            className="gk-nav gk-small"
            onClick={() => {
              const code = lang === "hi" ? "en" : "hi";
              setLang(code);
              localStorage.setItem("gk-lang", code);
              toast(code === "hi" ? "Bhasha: Hinglish" : "Language: English");
            }}
          >
            English / Hinglish
          </button>
          <button type="button" className="gk-nav gk-small" onClick={() => window.close()}>
            Close window
          </button>
        </div>
        <div style={{ flex: 1, overflow: "auto" }}>{P ? <P key={`${page}-${n}`} /> : null}</div>
      </div>
      <div className="gk">
        {modals.map((m) => (
          <React.Fragment key={m.id}>{m.node}</React.Fragment>
        ))}
      </div>
      {busy && (
        <div className="gk-modal-bg gk" style={{ zIndex: 80 }}>
          <div className="gk-card" style={{ minWidth: 420, maxWidth: 640 }}>
            <h2 className="gk-h2">Please wait</h2>
            <div>{progress || tw(busy)}</div>
            <div style={{ height: 6, background: "#E3E8F0", borderRadius: 3, overflow: "hidden" }}>
              <div style={{ width: "40%", height: "100%", background: "#1F4E9D", animation: "gkbar 1.2s infinite linear" }} />
            </div>
            <style>{"@keyframes gkbar { from { margin-left: -40% } to { margin-left: 100% } }"}</style>
          </div>
        </div>
      )}
      {toastText && <div className="gk gk-toast">{toastText}</div>}
    </DeskContext.Provider>
  );
}

function PromptBox({ title, body, value, opts, close }: { title: string; body: string; value: string; opts: { password?: boolean; multiline?: boolean }; close: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  return (
    <Modal title={title} width={620} foot={[<Btn key="c" text="Cancel" onClick={() => close(null)} />, <Btn key="o" text="OK" kind="primary" onClick={() => close(v)} />]}>
      <div style={{ whiteSpace: "pre-wrap" }}>{body}</div>
      {opts.multiline ? <Area value={v} onChange={setV} rows={8} /> : <Text value={v} onChange={setV} password={opts.password} width="100%" />}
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

export { Strip };
