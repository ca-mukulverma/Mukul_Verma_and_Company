// Pure decisions of the automatic checks and of agent updates (no storage), so they can be tested alone.
import type { AuditSettings, Issue } from "./types";

export interface AutoRun { at: string; from: string; to: string; opened: number; reopened: number; closed: number; problems: string[] }

/** The period checked: this financial year; in April and May also the last one (March papers still come in). */
export function autoFrom(today: string) {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const fy = m >= 4 ? y : y - 1;
  return `${m === 4 || m === 5 ? fy - 1 : fy}-04-01`;
}

/** Something arrived after the last automatic run: a pull from Tally or a file. */
export function somethingNew(last: AutoRun | null, lastPull: string | null, fileTimes: string[]) {
  const newest = [lastPull ?? "", ...fileTimes].sort().pop() ?? "";
  return !!newest && (!last || newest > last.at);
}

/** The points a run found or brought back (started at `start`). */
export function newPoints(issues: Issue[], start: string) {
  return issues.filter((i) => i.status !== "closed" && (i.firstFound >= start || i.events.some((e) => e.what === "reopened" && e.at >= start)));
}

export function message(s: AuditSettings, points: Issue[], problems: string[]) {
  const high = points.filter((i) => i.severity === "high").length;
  const list = [...points].sort((a, b) => (a.severity === "high" ? 0 : 1) - (b.severity === "high" ? 0 : 1)).slice(0, 5).map((i) => `• ${i.title}`);
  const parts = [
    points.length ? `${points.length} new point(s)${high ? `, ${high} high` : ""} from today's documents and Tally:` : "",
    ...list,
    points.length > 5 ? `… and ${points.length - 5} more.` : "",
    problems.length ? `Could not read: ${problems.slice(0, 3).join("; ")}. Ask the client's staff to put the file again.` : "",
    `Open: /dashboard/audit/${s.code}#issues`,
  ];
  return { title: `Audit: ${s.name}${points.length ? ` – ${points.length} new point(s)` : " – a file could not be read"}`, content: parts.filter(Boolean).join("\n") };
}

// ------------------------------------------------------------------ agent updates

export interface Latest { version: string; url: string; sha256: string; notes: string; mandatory: boolean }

/** "1.10.0" > "1.9.2" (same rule as Control Centre). */
export function vcmp(a: string, b: string) {
  const pa = a.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
  const pb = b.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * What the heartbeat tells a PC about updates: install `version` now, or nothing. A newer version is installed by
 * itself when the client is on "auto", when Admin published it as mandatory, or once MVC staff approved it.
 */
export function updateFor(pcVersion: string, latest: Latest | null, s: Pick<AuditSettings, "updates">, approved: string | null) {
  if (!latest || !pcVersion || vcmp(latest.version, pcVersion) <= 0) return null;
  if (s.updates === "ask" && !latest.mandatory && approved !== latest.version) return null;
  return { version: latest.version, url: latest.url, sha256: latest.sha256 };
}

