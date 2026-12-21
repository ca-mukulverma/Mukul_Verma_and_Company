// The Accounts section: clients whose books MVC keeps, each with its own desk
// that opens in a separate window (docs/ACCOUNTS.md). Shared by the menu, the
// cards page, the allotment switches and the server checks.

export type DeskLevel = "staff" | "reviewer";

export interface AccountsDesk {
  code: "sg" | "gudakesa" | "mc" | "amrapali" | "advitiya";
  name: string;
  short: string;
  // The window the desk works in
  window: string;
  // Launcher page inside the portal
  page: string;
  about: string;
  // Has a second switch (Reviewer: may close a month)
  hasReviewer: boolean;
}

export const ACCOUNTS_DESKS: AccountsDesk[] = [
  {
    code: "sg",
    name: "SG Industrial Traders",
    short: "SG",
    window: "/accounts/sg",
    page: "/dashboard/accounts/sg",
    about: "Sales bills from Excel into SG's TallyPrime (SG Desk).",
    hasReviewer: false,
  },
  {
    code: "gudakesa",
    name: "Gudakesa Technologies",
    short: "Gudakesa",
    window: "/accounts/gudakesa",
    page: "/dashboard/accounts/gudakesa",
    about: "Billing, bank, purchases & RCM, payroll, GST, TDS, MIS and month close (Gudakesa Desk).",
    hasReviewer: true,
  },
  {
    // Two companies on one desk (one SOP): Shri Mangalnath Constructions + Clump & Coppice Pvt Ltd
    code: "mc",
    name: "Mangalnath & Clump",
    short: "Mangalnath & Clump",
    window: "/accounts/mc",
    page: "/dashboard/accounts/mc",
    about: "Shri Mangalnath Constructions and Clump & Coppice: bank statements into Tally, Suspense list for the client and clearing (Mangalnath & Clump Desk).",
    hasReviewer: false,
  },
  {
    // The SG Desk engine and screens for a second client (docs/AMRAPALI_DESK.md)
    code: "amrapali",
    name: "Amrapali Jewellers Ratna Showroom",
    short: "Amrapali",
    window: "/accounts/amrapali",
    page: "/dashboard/accounts/amrapali",
    about:
      "Sales from the billing software's Excel and handwritten bills, and purchases, into Amrapali's TallyPrime stock-wise (Jewellery 3%, Gems 0.25%, Gift 5% / 18%); GSTR-2B check (Amrapali Desk).",
    hasReviewer: false,
  },
  {
    // Advitiya Imaging & Medical Systems Pvt Ltd: the same MVC Desk engine as Mangalnath & Clump, its own client pack
    code: "advitiya",
    name: "Advitiya Imaging",
    short: "Advitiya Imaging",
    window: "/accounts/advitiya",
    page: "/dashboard/accounts/advitiya",
    about: "Advitiya Imaging & Medical Systems: Day Sheet sales (cash / UPI / Madhuban credit), expense and consumable vouchers, bank, loan interest, salary + EPF, TDS and the quarterly TDS return data (Advitiya Imaging Desk).",
    hasReviewer: false,
  },
];

export const deskByCode = (code: string) => ACCOUNTS_DESKS.find((d) => d.code === code) ?? null;

interface SessionLike {
  role?: string;
  canUseSgDesk?: boolean;
  accountsDesks?: Record<string, string> | null;
}

// The level this person has on a desk: Admin always "admin"; null = not allotted
export function deskLevel(user: SessionLike | null | undefined, code: string): DeskLevel | "admin" | null {
  if (!user) return null;
  if (user.role === "ADMIN") return "admin";
  if (code === "sg") return user.canUseSgDesk ? "staff" : null;
  const v = user.accountsDesks?.[code];
  return v === "staff" || v === "reviewer" ? v : null;
}

// Menu switches from the session
export function accountsFlags(user: SessionLike | null | undefined) {
  const sgDesk = !!deskLevel(user, "sg");
  const gudakesa = !!deskLevel(user, "gudakesa");
  const mcDesk = !!deskLevel(user, "mc");
  const amrapaliDesk = !!deskLevel(user, "amrapali");
  const advitiyaDesk = !!deskLevel(user, "advitiya");
  // Audit Desk (docs/AUDIT_DESK.md): any internal-audit client allotted ("audit:<CODE>" in accountsDesks)
  const audit = user?.role === "ADMIN" || Object.keys(user?.accountsDesks ?? {}).some((k) => k.startsWith("audit:"));
  return { sgDesk, gudakesa, mcDesk, amrapaliDesk, advitiyaDesk, accounts: sgDesk || gudakesa || mcDesk || amrapaliDesk || advitiyaDesk, audit };
}
