"use client";

// Building blocks of the Gudakesa Desk window, made to look and work like the
// desktop app's screens (gk/ui/common.py): same colours, cards, tables with
// sortable columns and coloured rows, big buttons, "please wait" box, English /
// Hinglish words and the help shown when the mouse rests on a button.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { GkEngine } from "./engine";

export const ACCENT = "#1F4E9D";
export const ACCENT2 = "#2E7D5B";
export const WARN = "#B26A00";
export const BAD = "#B3261E";
export const MUTED = "#6B7280";
export const BG = "#F4F6FA";

export const CSS = `
.gk { font-family: 'Segoe UI', 'Noto Sans', Arial, sans-serif; font-size: 13.5px; color: #1F2937; background: ${BG}; }
.gk * { box-sizing: border-box; }
.gk-side { background: #13284B; width: 232px; display: flex; flex-direction: column; }
.gk-brand { color: white; font-size: 18px; font-weight: 700; padding: 18px 20px 2px 20px; }
.gk-brandsub { color: #8FA6CC; font-size: 11.5px; padding: 0 20px 14px 20px; white-space: pre-line; }
.gk-nav { color: #C9D6EE; background: transparent; border: none; text-align: left; padding: 9px 18px; font-size: 14px;
  border-radius: 8px; margin: 1px 10px; cursor: pointer; width: calc(100% - 20px); }
.gk-nav:hover { background: #1E3A69; color: white; }
.gk-nav.on { background: #2D5BA8; color: white; font-weight: 600; }
.gk-small { font-size: 11.5px; padding: 4px 18px; }
.gk-page { padding: 22px 28px; display: flex; flex-direction: column; gap: 14px; min-height: 100%; }
.gk-h1 { font-size: 22px; font-weight: 700; color: #111827; margin: 0; }
.gk-h2 { font-size: 15px; font-weight: 600; color: #111827; margin: 0; }
.gk-muted { color: ${MUTED}; }
.gk-card { background: white; border: 1px solid #E3E8F0; border-radius: 12px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.gk-btn { background: white; border: 1px solid #CBD5E1; border-radius: 8px; padding: 7px 14px; cursor: pointer; font-size: 13.5px; white-space: nowrap; }
.gk-btn:hover { border-color: ${ACCENT}; background: #F0F5FF; }
.gk-btn:disabled { color: #9CA3AF; background: #F3F4F6; cursor: default; }
.gk-btn.primary { background: ${ACCENT}; color: white; border: none; font-weight: 600; }
.gk-btn.primary:hover { background: #183F80; }
.gk-btn.good { background: ${ACCENT2}; color: white; border: none; font-weight: 600; }
.gk-btn.good:hover { background: #246548; }
.gk-btn.danger { color: ${BAD}; }
.gk-in { background: white; border: 1px solid #CBD5E1; border-radius: 7px; padding: 5px 8px; font-size: 13.5px; font-family: inherit; }
.gk-in:focus { outline: none; border: 1.5px solid ${ACCENT}; }
.gk-cell { background: white; border: 1px solid transparent; border-radius: 4px; padding: 3px 5px; font-size: 13px; font-family: inherit; box-sizing: border-box; }
.gk-cell:focus { outline: none; border: 1.5px solid ${ACCENT}; }
.gk-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.gk-stretch { flex: 1; }
.gk-tablewrap { background: white; border: 1px solid #E3E8F0; border-radius: 10px; overflow: auto; min-height: 120px; }
.gk-table { border-collapse: separate; border-spacing: 0; width: 100%; font-size: 13px; }
.gk-table th { position: sticky; top: 0; background: #EEF2F8; border-bottom: 1px solid #DDE3EC; padding: 7px 6px; font-weight: 600;
  color: #374151; text-align: left; white-space: pre-line; cursor: pointer; user-select: none; z-index: 1; }
.gk-table td { padding: 5px 6px; border-bottom: 1px solid #EEF1F6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 520px; }
.gk-table tr:nth-child(even) td { background: #FAFBFD; }
.gk-table tr.sel td { background: #DCE8FF !important; }
.gk-table td.num { text-align: right; }
.gk-tabs { display: flex; gap: 4px; border-bottom: 1px solid #E3E8F0; flex-wrap: wrap; }
.gk-tab { background: transparent; border: none; padding: 8px 18px; border-bottom: 3px solid transparent; color: ${MUTED}; font-weight: 600; cursor: pointer; font-size: 13.5px; }
.gk-tab.on { color: ${ACCENT}; border-bottom: 3px solid ${ACCENT}; }
.gk-modal-bg { position: fixed; inset: 0; background: rgba(17,24,39,.35); display: flex; align-items: center; justify-content: center; z-index: 50; }
.gk-modal { background: ${BG}; border-radius: 12px; box-shadow: 0 20px 60px rgba(0,0,0,.3); display: flex; flex-direction: column;
  max-width: 96vw; max-height: 92vh; }
.gk-modal-title { padding: 12px 18px; font-weight: 600; border-bottom: 1px solid #E3E8F0; background: white; border-radius: 12px 12px 0 0; }
.gk-modal-body { padding: 14px 18px; overflow: auto; display: flex; flex-direction: column; gap: 10px; flex: 1; }
.gk-modal-foot { padding: 10px 18px; border-top: 1px solid #E3E8F0; display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
.gk-form { display: grid; grid-template-columns: max-content 1fr; gap: 7px 12px; align-items: center; }
.gk-form > label { color: #374151; }
.gk-toast { position: fixed; right: 30px; bottom: 30px; background: #111827; color: white; padding: 10px 18px; border-radius: 8px; z-index: 60; }
.gk-tip { position: fixed; background: #111827; color: white; padding: 6px 8px; border-radius: 4px; font-size: 12px; max-width: 360px; z-index: 70; pointer-events: none; }
.gk-list-item { padding: 5px 2px; cursor: pointer; }
.gk-list-item:hover { background: #F0F5FF; }
`;

// ─── money / dates as the desktop shows them ────────────────────────────────
export function inr(v: unknown): string {
  const n = Number(v ?? 0);
  if (!isFinite(n)) return String(v);
  const neg = n < 0;
  const parts = Math.abs(n).toFixed(2).split(".");
  let whole = parts[0];
  const frac = parts[1];
  if (whole.length > 3) {
    let head = whole.slice(0, -3);
    const tail = whole.slice(-3);
    const parts: string[] = [];
    while (head.length > 2) {
      parts.unshift(head.slice(-2));
      head = head.slice(0, -2);
    }
    if (head) parts.unshift(head);
    whole = parts.join(",") + "," + tail;
  }
  return (neg ? "-" : "") + whole + "." + frac;
}
export function fmtDate(v: unknown): string {
  if (!v) return "";
  const s = String(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : s;
}
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const lastMonth = () => {
  const d = new Date();
  d.setDate(0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

// ─── the desk context: engine, words, dialogs ───────────────────────────────
export interface UiText {
  BUTTONS: Record<string, [string, string, string]>;
  WORDS: Record<string, string>;
}

export interface Desk {
  engine: GkEngine;
  user: { login: string; name: string; role: "admin" | "reviewer" | "staff" };
  lang: "en" | "hi";
  text: UiText;
  go: (page: string, then?: string) => void;
  page: string;
  // run something with the "please wait" box; errors shown as a message
  run: <T>(title: string, fn: () => Promise<T>, opts?: { onFail?: (e: string) => boolean | void }) => Promise<T | undefined>;
  info: (title: string, text: string) => Promise<void>;
  ask: (title: string, text: string) => Promise<boolean>;
  prompt: (title: string, text: string, value?: string, opts?: { password?: boolean; multiline?: boolean }) => Promise<string | null>;
  choose: (title: string, text: string, options: string[], value?: string) => Promise<string | null>;
  results: (title: string, lines: [boolean, string][]) => Promise<void>;
  toast: (text: string) => void;
  dialog: <T>(render: (close: (v: T | null) => void) => React.ReactNode) => Promise<T | null>;
  // a page asks another page to do something when it opens (e.g. Home → Billing "new order")
  pending: React.MutableRefObject<string | null>;
  settings: Record<string, string>;
  reloadSettings: () => Promise<void>;
  isAdmin: boolean;
  isReviewer: boolean;
}

export const DeskContext = createContext<Desk | null>(null);
export function useDesk() {
  const d = useContext(DeskContext);
  if (!d) throw new Error("outside the desk");
  return d;
}

export function useT() {
  const { lang, text } = useDesk();
  return useCallback(
    (en: string) => {
      const k = en.replace(/&&/g, "&").trim();
      if (lang === "hi") return text.BUTTONS[k]?.[0] ?? text.WORDS[k] ?? k;
      return k;
    },
    [lang, text]
  );
}
export function useTip() {
  const { lang, text } = useDesk();
  return useCallback((en: string) => text.BUTTONS[en.replace(/&&/g, "&").trim()]?.[lang === "hi" ? 2 : 1] ?? "", [lang, text]);
}

// ─── widgets ────────────────────────────────────────────────────────────────
export function Btn({ text, kind = "", onClick, tip, disabled, style }: { text: string; kind?: "" | "primary" | "good" | "danger"; onClick?: () => void; tip?: string; disabled?: boolean; style?: React.CSSProperties }) {
  const t = useT();
  const tp = useTip();
  return (
    <button type="button" className={`gk-btn ${kind}`} onClick={onClick} disabled={disabled} title={tp(text) || tip || undefined} style={style}>
      {t(text)}
    </button>
  );
}

export function L({ children }: { children: string }) {
  const t = useT();
  return <>{t(children)}</>;
}

export function H1({ children }: { children: string }) {
  return (
    <h1 className="gk-h1">
      <L>{children}</L>
    </h1>
  );
}
export function H2({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  const t = useT();
  return (
    <h2 className="gk-h2" style={style}>
      {typeof children === "string" ? t(children) : children}
    </h2>
  );
}
export function Muted({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  const t = useT();
  return (
    <div className="gk-muted" style={style}>
      {typeof children === "string" ? t(children) : children}
    </div>
  );
}

export function Page({ title, subtitle, head, children }: { title: string; subtitle?: string; head?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="gk-page">
      <div className="gk-row" style={{ alignItems: "flex-start" }}>
        <div className="gk-stretch" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <H1>{title}</H1>
          {subtitle && <Muted>{subtitle}</Muted>}
        </div>
        {head}
      </div>
      {children}
    </div>
  );
}

export function Card({ title, children, style }: { title?: string; children?: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div className="gk-card" style={style}>
      {title && <H2>{title}</H2>}
      {children}
    </div>
  );
}

export function Stat({ title, value, sub, color = ACCENT, onClick }: { title: string; value: string; sub?: string; color?: string; onClick?: () => void }) {
  return (
    <div className="gk-card" style={{ minHeight: 110, cursor: onClick ? "pointer" : undefined, flex: 1, minWidth: 170 }} onClick={onClick}>
      <Muted>{title}</Muted>
      <div style={{ fontSize: 26, fontWeight: 700, color }}>{value}</div>
      {sub && <Muted>{sub}</Muted>}
    </div>
  );
}

export function Row({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div className="gk-row" style={style}>
      {children}
    </div>
  );
}
export const Stretch = () => <div className="gk-stretch" />;

export function Tabs({ tabs, value, onChange }: { tabs: [string, string][]; value: string; onChange: (k: string) => void }) {
  const t = useT();
  return (
    <div className="gk-tabs">
      {tabs.map(([k, label]) => (
        <button key={k} type="button" className={`gk-tab ${value === k ? "on" : ""}`} onClick={() => onChange(k)}>
          {t(label)}
        </button>
      ))}
    </div>
  );
}

// ─── table (gk/ui/common.Table) ─────────────────────────────────────────────
export type ColKind = "text" | "money" | "money0" | "date" | "num";
export type Col = [key: string, label: string, width: number, kind: ColKind];
export type Row_ = Record<string, unknown>;

export function useSelection<T extends Row_>(rows: T[]) {
  const [sel, setSel] = useState<number[]>([]);
  useEffect(() => setSel([]), [rows]);
  return { sel, setSel, selected: sel.map((i) => rows[i]).filter(Boolean) as T[], current: (rows[sel[0]] ?? null) as T | null };
}

export function Table<T extends Row_>({
  cols,
  rows,
  sel,
  setSel,
  tint,
  onDouble,
  multi = true,
  height,
  maxHeight,
}: {
  cols: Col[];
  rows: T[];
  sel?: number[];
  setSel?: (s: number[]) => void;
  tint?: (row: T, i: number) => { color: string; col?: number } | null | undefined;
  onDouble?: (row: T) => void;
  multi?: boolean;
  height?: number | string;
  maxHeight?: number | string;
}) {
  const t = useT();
  const [sort, setSort] = useState<{ col: number; asc: boolean } | null>(null);
  const last = useRef<number | null>(null);
  useEffect(() => setSort(null), [rows]);
  const order = useMemo(() => {
    const idx = rows.map((_, i) => i);
    if (!sort) return idx;
    const [key, , , kind] = cols[sort.col];
    const val = (r: T) => {
      const v = r[key];
      if (kind === "money" || kind === "money0" || kind === "num") return Number(v ?? 0) || 0;
      return String(v ?? "");
    };
    idx.sort((a, b) => {
      const x = val(rows[a]);
      const y = val(rows[b]);
      const c = x < y ? -1 : x > y ? 1 : 0;
      return sort.asc ? c : -c;
    });
    return idx;
  }, [rows, sort, cols]);
  const selected = new Set(sel ?? []);
  function click(i: number, e: React.MouseEvent) {
    if (!setSel) return;
    if (multi && (e.ctrlKey || e.metaKey)) {
      setSel(selected.has(i) ? [...selected].filter((x) => x !== i) : [...selected, i]);
    } else if (multi && e.shiftKey && last.current !== null) {
      const a = order.indexOf(last.current);
      const b = order.indexOf(i);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setSel(order.slice(lo, hi + 1));
      return;
    } else setSel([i]);
    last.current = i;
  }
  return (
    <div className="gk-tablewrap" style={{ height, maxHeight: maxHeight ?? (height ? undefined : 520) }}>
      <table className="gk-table">
        <thead>
          <tr>
            {cols.map(([key, label, width], ci) => (
              <th key={key + ci} style={{ minWidth: width || undefined }} onClick={() => setSort((s) => ({ col: ci, asc: s?.col === ci ? !s.asc : true }))}>
                {t(label)}
                {sort?.col === ci ? (sort.asc ? " ▲" : " ▼") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {order.map((i) => {
            const r = rows[i];
            const tn = tint?.(r, i);
            return (
              <tr key={i} className={selected.has(i) ? "sel" : ""} onClick={(e) => click(i, e)} onDoubleClick={() => onDouble?.(r)}>
                {cols.map(([key, , width, kind], ci) => {
                  const v = r[key];
                  let text: string;
                  if (kind === "money" || kind === "money0") text = v === null || v === undefined || v === "" || (kind === "money0" && !v) ? "" : inr(v);
                  else if (kind === "num") text = v === null || v === undefined || v === "" ? "" : String(typeof v === "number" ? +v.toFixed(6) : v);
                  else if (kind === "date") text = fmtDate(v);
                  else text = v === null || v === undefined ? "" : String(v);
                  const bg = tn && (tn.col === undefined || tn.col === ci) ? tn.color : undefined;
                  return (
                    <td key={key + ci} className={kind === "money" || kind === "money0" || kind === "num" ? "num" : ""} style={{ background: bg, maxWidth: Math.max(width || 0, 80) * 2.2 }} title={text.length > 40 ? text : undefined}>
                      {text}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ─── inputs ─────────────────────────────────────────────────────────────────
export function Text({ value, onChange, placeholder, width, style, password }: { value: string; onChange: (v: string) => void; placeholder?: string; width?: number | string; style?: React.CSSProperties; password?: boolean }) {
  return <input className="gk-in" type={password ? "password" : "text"} value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} style={{ width, ...style }} />;
}
export function Num({ value, onChange, width = 140, step = 0.01, min, max }: { value: number | null; onChange: (v: number) => void; width?: number; step?: number; min?: number; max?: number }) {
  const [s, setS] = useState(value === null || value === undefined ? "" : String(value));
  useEffect(() => {
    if (Number(s) !== value) setS(value === null || value === undefined ? "" : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      className="gk-in"
      type="number"
      step={step}
      min={min}
      max={max}
      value={s}
      onChange={(e) => {
        setS(e.target.value);
        onChange(Number(e.target.value || 0));
      }}
      style={{ width, textAlign: "right" }}
    />
  );
}
export function DateIn({ value, onChange, blank = false }: { value: string | null; onChange: (v: string | null) => void; blank?: boolean }) {
  return (
    <span className="gk-row" style={{ gap: 4, flexWrap: "nowrap" }}>
      <input className="gk-in" type="date" value={value ?? ""} onChange={(e) => onChange(e.target.value || (blank ? null : todayIso()))} style={{ width: 150 }} />
      {blank && value && (
        <button type="button" className="gk-btn" style={{ padding: "3px 8px" }} onClick={() => onChange(null)} title="blank">
          ×
        </button>
      )}
    </span>
  );
}
export function Select({ value, onChange, options, width, labels }: { value: string; onChange: (v: string) => void; options: string[]; width?: number | string; labels?: Record<string, string> }) {
  const t = useT();
  return (
    <select className="gk-in" value={value} onChange={(e) => onChange(e.target.value)} style={{ width }}>
      {options.map((o) => (
        <option key={o} value={o}>
          {labels?.[o] ?? t(o)}
        </option>
      ))}
    </select>
  );
}
let comboId = 0;
// Type-to-search list that also takes a new name (gk/ui/common.SearchCombo)
export function Combo({ value, onChange, items, width = 280, placeholder }: { value: string; onChange: (v: string) => void; items: string[]; width?: number | string; placeholder?: string }) {
  const id = useMemo(() => `gk-combo-${++comboId}`, []);
  return (
    <>
      <input className="gk-in" list={id} value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} style={{ width }} />
      <datalist id={id}>
        {items.map((i) => (
          <option key={i} value={i} />
        ))}
      </datalist>
    </>
  );
}
export function Area({ value, onChange, rows = 4, placeholder, style, readOnly }: { value: string; onChange?: (v: string) => void; rows?: number; placeholder?: string; style?: React.CSSProperties; readOnly?: boolean }) {
  return <textarea className="gk-in" value={value ?? ""} rows={rows} placeholder={placeholder} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} style={{ width: "100%", resize: "vertical", ...style }} />;
}
export function Check({ checked, onChange, label, tip }: { checked: boolean; onChange: (v: boolean) => void; label: string; tip?: string }) {
  const t = useT();
  return (
    <label className="gk-row" style={{ gap: 6, cursor: "pointer" }} title={tip}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {t(label)}
    </label>
  );
}
export function Form({ rows }: { rows: [string, React.ReactNode][] }) {
  const t = useT();
  return (
    <div className="gk-form">
      {rows.map(([label, field], i) => (
        <React.Fragment key={i}>
          <label>{t(label)}</label>
          <div className="gk-row" style={{ flexWrap: "nowrap" }}>
            {field}
          </div>
        </React.Fragment>
      ))}
    </div>
  );
}

// Choose files: returns them to the page (which puts them into the data folder)
export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = accept;
    inp.multiple = multiple;
    inp.onchange = () => resolve(inp.files ? [...inp.files] : []);
    inp.addEventListener("cancel", () => resolve([]));
    inp.click();
  });
}

// A data-folder file chosen in the window: saved under `folder` with its own name; returns the engine's path
export async function upload(engine: GkEngine, folder: string, file: File) {
  const name = file.name.replace(/[\\/]/g, "_");
  return engine.putFile(`${folder}/${name}`, file);
}

// Show / download a data-folder file (made by the engine)
export async function fileUrl(engine: GkEngine, path: string, type?: string) {
  const bytes = await engine.getFile(path);
  if (!bytes) throw new Error("The file is not there any more");
  const ext = path.toLowerCase().split(".").pop() ?? "";
  const mime =
    type ??
    ({ pdf: "application/pdf", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel", txt: "text/plain", json: "application/json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", zip: "application/zip", csv: "text/csv" } as Record<string, string>)[ext] ??
    "application/octet-stream";
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
}
export async function openFile(engine: GkEngine, path: string) {
  if (!path) return;
  const url = await fileUrl(engine, path);
  const ext = path.toLowerCase().split(".").pop() ?? "";
  if (["pdf", "png", "jpg", "jpeg", "txt", "json"].includes(ext)) window.open(url, "_blank");
  else saveUrl(url, path.split("/").pop() ?? "file");
}
export async function downloadFile(engine: GkEngine, path: string) {
  saveUrl(await fileUrl(engine, path), path.split("/").pop() ?? "file");
}
function saveUrl(url: string, name: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
}

// ─── PDF preview (gk/ui/common.PdfPreview) ──────────────────────────────────
export function PdfPreview({ path, empty = "Select an invoice to see it here", minWidth = 460 }: { path: string | null; empty?: string; minWidth?: number }) {
  const { engine } = useDesk();
  const t = useT();
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let gone = false;
    let made: string | null = null;
    setErr("");
    setUrl(null);
    if (path)
      fileUrl(engine, path).then(
        (u) => {
          made = u;
          if (!gone) setUrl(u);
        },
        () => !gone && setErr("Preview not available - use Open PDF")
      );
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path, engine]);
  return (
    <div style={{ minWidth, flex: 1, background: "white", border: "1px solid #E3E8F0", borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center", minHeight: 520 }}>
      {url ? <iframe src={url + "#toolbar=0&view=FitH"} style={{ width: "100%", height: "100%", minHeight: 620, border: "none", borderRadius: 10 }} title="PDF" /> : <span className="gk-muted">{t(err || empty)}</span>}
    </div>
  );
}

// ─── bar chart (gk/ui/common.BarChart) ──────────────────────────────────────
export function BarChart({ title, data }: { title: string; data: [string, number][] }) {
  const t = useT();
  const w = 560;
  const h = 230;
  const top = 34;
  const bottom = h - 28;
  const left = 12;
  const mx = Math.max(...data.map(([, v]) => v), 0) || 1;
  const slot = data.length ? (w - left * 2) / data.length : 0;
  const bw = Math.min(46, slot * 0.6);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: "100%", minHeight: 220 }}>
      <text x={8} y={18} fontWeight={700} fill="#374151" fontSize={13}>
        {t(title)}
      </text>
      {!data.length && (
        <text x={w / 2} y={h / 2} textAnchor="middle" fill={MUTED} fontSize={13}>
          No data yet
        </text>
      )}
      {data.map(([lab, v], i) => {
        const x = left + i * slot + (slot - bw) / 2;
        const bh = ((bottom - top) * Math.max(v, 0)) / mx;
        return (
          <g key={i}>
            <rect x={x} y={bottom - bh} width={bw} height={bh} rx={4} fill={ACCENT} />
            <text x={x + bw / 2} y={bottom + 16} textAnchor="middle" fontSize={12} fill="#4B5563">
              {lab}
            </text>
            <text x={x + bw / 2} y={bottom - bh - 5} textAnchor="middle" fontSize={12} fill="#4B5563">
              {v >= 100000 ? `${(v / 100000).toFixed(1)}L` : `${Math.round(v / 1000)}K`}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

// ─── dialogs ────────────────────────────────────────────────────────────────
export function Modal({ title, children, foot, width = 720, height }: { title: string; children: React.ReactNode; foot?: React.ReactNode; width?: number | string; height?: number | string }) {
  const t = useT();
  return (
    <div className="gk-modal-bg">
      <div className="gk-modal" style={{ width, height }}>
        <div className="gk-modal-title">{t(title)}</div>
        <div className="gk-modal-body">{children}</div>
        {foot && <div className="gk-modal-foot">{foot}</div>}
      </div>
    </div>
  );
}

// Colour message strip: red blocked, amber check, green ok
export function Strip({ level, children }: { level: "red" | "amber" | "green" | "grey"; children: React.ReactNode }) {
  const c = { red: ["#FDECEA", BAD], amber: ["#FFF8E1", "#8A5300"], green: ["#EAF6EE", "#1E6B45"], grey: ["#F3F4F6", "#1F2937"] }[level];
  return <div style={{ padding: 8, borderRadius: 8, background: c[0], color: c[1], fontWeight: level === "grey" ? 400 : 600, whiteSpace: "pre-wrap" }}>{children}</div>;
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): [T | null, () => void, boolean] {
  const [v, setV] = useState<T | null>(null);
  const [n, setN] = useState(0);
  const [busy, setBusy] = useState(false);
  const { info } = useDesk();
  useEffect(() => {
    let gone = false;
    setBusy(true);
    fn().then(
      (r) => {
        if (!gone) setV(r);
      },
      (e) => {
        if (!gone) info("Problem", String((e as Error)?.message ?? e));
      }
    ).finally(() => {
      if (!gone) setBusy(false);
    });
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return [v, () => setN((x) => x + 1), busy];
}
