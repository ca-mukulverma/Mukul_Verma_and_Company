// The 19 screens of the Gudakesa Desk window, by menu key (desk.tsx NAV)
import type { ComponentType } from "react";
import { ApprovePage, OutboxPage } from "./approve";
import { ChecksPage, ClosePage, InboxPage, SuspensePage } from "./automation";
import { BankPage } from "./bank";
import { BillingPage } from "./billing";
import { HomePage } from "./home";
import { AdminPage, PayrollPage, RulesPage } from "./payroll";
import { GstPage, MisPage, PurchasesPage, TdsPage } from "./reports";
import { LogPage, MastersPage, SettingsPage } from "./setup";

export const PAGES: Record<string, ComponentType> = {
  home: HomePage,
  inbox: InboxPage,
  billing: BillingPage,
  approve: ApprovePage,
  outbox: OutboxPage,
  bank: BankPage,
  suspense: SuspensePage,
  purchases: PurchasesPage,
  payroll: PayrollPage,
  gst: GstPage,
  tds: TdsPage,
  checks: ChecksPage,
  close: ClosePage,
  mis: MisPage,
  masters: MastersPage,
  rules: RulesPage,
  settings: SettingsPage,
  log: LogPage,
  admin: AdminPage,
};
