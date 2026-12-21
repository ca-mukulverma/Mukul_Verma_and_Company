/**
 * The desktop apps the MVC Control Centre looks after (docs/CONTROL_CENTRE.md, "Apps").
 * Each Desk client runs one of them (DeskClient.app) and each published version belongs to one (DeskRelease.app).
 * An app's installers are built by GitHub Actions in its own repository as <installer>_Setup_<version>.exe on tag
 * v<version>; the website reads them with GITHUB_DESK_TOKEN (give that token read access to every repository below).
 */
export type DeskApp = "GUDAKESA_DESK" | "SG_DESK" | "MC_DESK" | "AUDIT_DESK";

export interface DeskAppInfo {
  id: DeskApp;
  name: string; // shown to people
  repo: () => string; // owner/name on GitHub
  installer: string; // file name start: <installer>_Setup_<version>.exe
  agent: string; // User-Agent the app sends: <agent>/<version>
  usedFor: string; // one line for the download page
  // Release tags are <tagPrefix><version> (default "v"); an app built inside another repository uses its own prefix
  tagPrefix?: string;
  // GitHub Actions workflow file that builds a version; Control Centre → Updates can start it ("Build")
  buildWorkflow?: string;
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
  // Runs in the portal (Accounts → Mangalnath & Clump; Accounts → Advitiya Imaging uses the same engine); one Control
  // Centre client per company: MC_SMC, MC_CNC, ADVITIYA
  MC_DESK: {
    id: "MC_DESK",
    name: "MVC Desk (Mangalnath & Clump, Advitiya Imaging)",
    repo: () => process.env.GITHUB_MC_DESK_REPO || "ca-mukulverma/mvc-desk",
    installer: "MCDesk",
    agent: "MCDesk",
    usedFor: "bank statements and suspense into TallyPrime",
  },
  // The Windows Audit Agent for internal-audit clients (docs/AUDIT_DESK.md): reads Tally read-only and the drop
  // folder; installed on every PC of the client's office. One key per client company.
  AUDIT_DESK: {
    id: "AUDIT_DESK",
    name: "Audit Agent",
    // built from audit-agent/ in this repository by .github/workflows/audit-agent.yml (tags audit-agent-v1.2.0)
    repo: () => process.env.GITHUB_AUDIT_AGENT_REPO || "ca-mukulverma/Mukul_Verma_and_Company",
    installer: "MVCAuditAgent",
    agent: "MVCAuditAgent",
    usedFor: "internal audit: reads Tally (read-only) and the shared documents folder for MVC",
    tagPrefix: "audit-agent-v",
    buildWorkflow: "audit-agent.yml",
  },
};

export const DESK_APP_IDS = Object.keys(DESK_APPS) as DeskApp[];
export const DEFAULT_DESK_APP: DeskApp = "GUDAKESA_DESK";

/** A stored / sent value as a known app (anything else = Gudakesa Desk, the first app). */
export const asDeskApp = (v: unknown): DeskApp =>
  typeof v === "string" && (DESK_APP_IDS as string[]).includes(v) ? (v as DeskApp) : DEFAULT_DESK_APP;

export const deskApp = (v: unknown) => DESK_APPS[asDeskApp(v)];
