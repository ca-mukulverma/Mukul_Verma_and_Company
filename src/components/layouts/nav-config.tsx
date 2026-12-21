import {
  BookOpenCheck,
  Briefcase,
  Building2,
  CalendarCheck,
  ClipboardList,
  FileSpreadsheet,
  Fingerprint,
  HelpCircle,
  Landmark,
  HardHat,
  ScanLine,
  LayoutDashboard,
  ListChecks,
  ListTodo,
  MessageCircle,
  Receipt,
  RadioTower,
  Settings,
  ShieldCheck,
  Sparkles,
  Flame,
  Gem,
  TrendingUp,
  Users,
} from "lucide-react";

// The menu, shared by the sidebar, the phone menu, the bottom bar, the
// search box and the keyboard shortcuts, so they never disagree.

export const STAFF_ROLES = ["ADMIN", "PARTNER", "BUSINESS_CONSULTANT", "BUSINESS_EXECUTIVE"];
const MANAGERS = ["ADMIN", "PARTNER"];

export interface NavItem {
  title: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: string[];
  // "g" then this key opens the page
  shortcut?: string;
  // Partners see it only when Admin switched it on for them (Admins always do)
  partnerNeeds?: keyof NavFlags;
  // Only Admins and the people Admin allotted it to see it
  allottedOnly?: keyof NavFlags;
}

// Per-person switches from the session that show more pages
export interface NavFlags {
  debtors?: boolean;
  // SG Desk (docs/SG_DESK.md)
  sgDesk?: boolean;
  // Gudakesa Desk (docs/ACCOUNTS.md)
  gudakesa?: boolean;
  // Mangalnath & Clump Desk (docs/ACCOUNTS.md)
  mcDesk?: boolean;
  // Amrapali Desk (docs/AMRAPALI_DESK.md)
  amrapaliDesk?: boolean;
  // Advitiya Imaging Desk (docs/ACCOUNTS.md)
  advitiyaDesk?: boolean;
  // Any Accounts desk allotted (the Accounts cards page)
  accounts?: boolean;
  // Any internal-audit client allotted (docs/AUDIT_DESK.md)
  audit?: boolean;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

export function roleDashboardPath(role: string) {
  switch (role) {
    case "ADMIN":
      return "/dashboard/admin";
    case "PARTNER":
      return "/dashboard/partner";
    default:
      return "/dashboard/junior";
  }
}

export function navGroups(role: string, flags: NavFlags = {}): NavGroup[] {
  const groups: NavGroup[] = [
    {
      title: "My work",
      items: [
        { title: "Today", href: "/dashboard/my-work", icon: ListTodo, roles: STAFF_ROLES, shortcut: "m" },
        { title: "Tasks", href: "/dashboard/tasks", icon: ClipboardList, roles: STAFF_ROLES, shortcut: "t" },
        { title: "Compliance", href: "/dashboard/compliance", icon: CalendarCheck, roles: STAFF_ROLES, shortcut: "p" },
        // Annual GST returns, also for outside parties (docs/GSTR9.md)
        { title: "GSTR 9 & 9C", href: "/dashboard/gstr9", icon: FileSpreadsheet, roles: STAFF_ROLES, shortcut: "9" },
        // Client WhatsApp groups (docs/WHATSAPP_INTAKE.md)
        { title: "WhatsApp", href: "/dashboard/whatsapp", icon: MessageCircle, roles: STAFF_ROLES, shortcut: "h" },
      ],
    },
    {
      title: "Clients",
      items: [{ title: "Clients", href: "/dashboard/clients", icon: Briefcase, roles: STAFF_ROLES, shortcut: "c" }],
    },
    {
      title: "Office",
      items: [
        { title: "Billing", href: "/dashboard/billing", icon: Receipt, roles: STAFF_ROLES, shortcut: "b" },
        // Sundry Debtors from Tally (docs/TALLY_DEBTORS.md)
        { title: "Debtors", href: "/dashboard/debtors", icon: Landmark, roles: MANAGERS, shortcut: "r", partnerNeeds: "debtors" },
        // S.G Industrial Traders' sales into their Tally, for the staff allotted it (docs/SG_DESK.md)
        // Sales from MVC's and B Edge's Tally, with the year before (docs/TALLY_DEBTORS.md)
        { title: "Sales", href: "/dashboard/sales", icon: TrendingUp, roles: ["ADMIN"], shortcut: "l" },
        // Everyone sees their own work; Admin and the partners allowed see everyone's
        { title: "Work done", href: "/dashboard/work-done", icon: ListChecks, roles: STAFF_ROLES, shortcut: "k" },
        { title: "Dashboard", href: roleDashboardPath(role), icon: LayoutDashboard, roles: STAFF_ROLES, shortcut: "d" },
      ],
    },
    {
      // Clients' books kept by MVC; each desk opens in its own window (docs/ACCOUNTS.md)
      title: "Accounts",
      items: [
        { title: "Accounts", href: "/dashboard/accounts", icon: BookOpenCheck, roles: STAFF_ROLES, shortcut: "y", allottedOnly: "accounts" },
        { title: "SG Industrial Traders", href: "/dashboard/accounts/sg", icon: Flame, roles: STAFF_ROLES, shortcut: "j", allottedOnly: "sgDesk" },
        { title: "Gudakesa Technologies", href: "/dashboard/accounts/gudakesa", icon: Building2, roles: STAFF_ROLES, shortcut: "g", allottedOnly: "gudakesa" },
        // Internal audit of clients: weekly visits, cash vouching, checks on the books the agent brings (docs/AUDIT_DESK.md)
        { title: "Internal Audit", href: "/dashboard/audit", icon: ShieldCheck, roles: STAFF_ROLES, shortcut: "i", allottedOnly: "audit" },
        { title: "Mangalnath & Clump", href: "/dashboard/accounts/mc", icon: HardHat, roles: STAFF_ROLES, shortcut: "n", allottedOnly: "mcDesk" },
        // Amrapali Jewellers' sales and purchases into their Tally, stock-wise (docs/AMRAPALI_DESK.md)
        { title: "Amrapali Jewellers", href: "/dashboard/accounts/amrapali", icon: Gem, roles: STAFF_ROLES, shortcut: "v", allottedOnly: "amrapaliDesk" },
        { title: "Advitiya Imaging", href: "/dashboard/accounts/advitiya", icon: ScanLine, roles: STAFF_ROLES, shortcut: "x", allottedOnly: "advitiyaDesk" },
      ],
    },
    {
      title: "Admin",
      items: [
        {
          title: "Users",
          href: role === "ADMIN" ? "/dashboard/admin/users" : "/dashboard/partner/users",
          icon: Users,
          roles: MANAGERS,
          shortcut: "u",
        },
        { title: "Attendance", href: "/dashboard/attendance", icon: Fingerprint, roles: ["ADMIN"], shortcut: "a" },
        { title: "Control Centre", href: "/dashboard/admin/control-centre", icon: RadioTower, roles: ["ADMIN"], shortcut: "o" },
      ],
    },
    {
      title: "Settings",
      items: [
        { title: "Settings", href: "/dashboard/settings", icon: Settings, roles: STAFF_ROLES, shortcut: "s" },
        { title: "What's new", href: "/dashboard/whats-new", icon: Sparkles, roles: STAFF_ROLES, shortcut: "w" },
        { title: "Help", href: "/dashboard/help", icon: HelpCircle, roles: STAFF_ROLES, shortcut: "e" },
      ],
    },
  ];

  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          item.roles.includes(role) &&
          (!item.partnerNeeds || role !== "PARTNER" || !!flags[item.partnerNeeds]) &&
          (!item.allottedOnly || role === "ADMIN" || !!flags[item.allottedOnly])
      ),
    }))
    .filter((group) => group.items.length > 0);
}

export function navItems(role: string, flags: NavFlags = {}) {
  return navGroups(role, flags).flatMap((group) => group.items);
}

// The four pages on the phone's bottom bar (the fifth button opens the menu)
export const BOTTOM_BAR_HREFS = ["/dashboard/my-work", "/dashboard/tasks", "/dashboard/compliance", "/dashboard/clients"];

// The page a path belongs to: the longest menu link it starts with
export function activeHref(pathname: string | null, items: NavItem[]) {
  if (!pathname) return null;
  let best: string | null = null;
  for (const item of items) {
    if (pathname === item.href || pathname.startsWith(`${item.href}/`)) {
      if (!best || item.href.length > best.length) best = item.href;
    }
  }
  return best;
}
