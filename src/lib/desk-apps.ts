/**
 * The desktop apps the MVC Control Centre looks after (docs/CONTROL_CENTRE.md, "Apps").
 * Each Desk client runs one of them (DeskClient.app) and each published version belongs to one (DeskRelease.app).
 * An app's installers are built by GitHub Actions in its own repository as <installer>_Setup_<version>.exe on tag
 * v<version>; the website reads them with GITHUB_DESK_TOKEN (give that token read access to every repository below).
 */
export type DeskApp = "GUDAKESA_DESK" | "SG_DESK" | "AUDIT_DESK";

export interface DeskAppInfo {
  id: DeskApp;
  name: string; // shown to people
  repo: () => string; // owner/name on GitHub
  installer: string; // file name start: <installer>_Setup_<version>.exe
  agent: string; // User-Agent the app sends: <agent>/<version>
  usedFor: string; // one line for the download page
}

export const DESK_APPS: Record<DeskApp, DeskAppInfo> = {
  GUDAKESA_DESK: {
    id: "GUDAKESA_DESK",
    name: "Gudakesa Desk",
    repo: () => process.env.GITHUB_DESK_REPO || "ca-mukulverma/gudakesa-desk",
    installer: "GudakesaDesk",
    agent: "GudakesaDesk",
    usedFor: "billing, bank, purchases and salary into TallyPrime",
  },
  SG_DESK: {
    id: "SG_DESK",
    name: "SG Desk",
    repo: () => process.env.GITHUB_SG_DESK_REPO || "ca-mukulverma/sg-desk",
    installer: "SGDesk",
    agent: "SGDesk",
    usedFor: "sales bills and cash memos into TallyPrime",
  },
  // The Windows Audit Agent for internal-audit clients (docs/AUDIT_DESK.md): reads Tally read-only and the drop
  // folder; installed on every PC of the client's office. One key per client company.
  AUDIT_DESK: {
    id: "AUDIT_DESK",
    name: "Audit Agent",
    repo: () => process.env.GITHUB_AUDIT_AGENT_REPO || "ca-mukulverma/audit-agent",
    installer: "MVCAuditAgent",
    agent: "MVCAuditAgent",
    usedFor: "internal audit: reads Tally (read-only) and the drop folder for MVC",
  },
};

export const DESK_APP_IDS = Object.keys(DESK_APPS) as DeskApp[];
export const DEFAULT_DESK_APP: DeskApp = "GUDAKESA_DESK";

/** A stored / sent value as a known app (anything else = Gudakesa Desk, the first app). */
export const asDeskApp = (v: unknown): DeskApp =>
  typeof v === "string" && (DESK_APP_IDS as string[]).includes(v) ? (v as DeskApp) : DEFAULT_DESK_APP;

export const deskApp = (v: unknown) => DESK_APPS[asDeskApp(v)];
