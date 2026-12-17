import { NextResponse } from "next/server";
import {
  isAuthorizedCron,
  runBillingEmailDelivery,
  runCleanupNotifications,
  runCompliance,
  runDailyDigest,
  runStep,
} from "@/lib/cron-jobs";
import { runAnnouncementPushes } from "@/lib/whats-new-server";
import { sendAttendanceReminders } from "@/lib/attendance";
import { alertMissingDeskReports } from "@/lib/desk";
import { cleanupLedgerShares, sendMonthlyRecoveryReport } from "@/lib/tally-debtors";
import { purgeFiledWorkbenchFiles } from "@/lib/gstr1-workbench";
import { purgeFiledToolFiles } from "@/lib/gst-tools";
import { runAuditReports } from "@/lib/audit/notify";
import { runAutoChecks, runDailyGst } from "@/lib/audit/auto";
import { runFollowUps } from "@/lib/audit/followup-desk";

export const maxDuration = 60;

// The one daily background job (see vercel.json: 06:28 UTC = 11:58 AM India
// time, Sundays included).
//
// Why one job: separate crons at 06:00, 07:00, 10:30 and 12:00 IST each woke
// the Neon database on their own, and every wake bills at least 5 minutes of
// compute. Running them together, inside office hours when the database is
// usually already awake, costs at most one short wake a day.
//
// Order: the jobs people see first (new compliance periods, then each
// person's daily digest of tasks, compliance and billing), then
// housekeeping, then the mailbox check (slowest, talks to IMAP) last. Each step
// is isolated: one failing does not stop the rest.
//
// Vercel Cron calls this with GET and "Authorization: Bearer <CRON_SECRET>".
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Sequential on purpose: one database connection, predictable run time.
  const steps = [
    // New periods first, so the digest counts them
    await runStep("compliance", runCompliance),
    await runStep("daily-digest", runDailyDigest),
    // After 11:30 AM office time: who hasn't marked attendance yet
    await runStep("attendance-reminders", sendAttendanceReminders),
    // A new feature's What's new push, once (lib/whats-new.ts)
    await runStep("whats-new", runAnnouncementPushes),
    // Control Centre: clients whose desktop software sent no report for the last weekday
    await runStep("desk-missing-reports", () => alertMissingDeskReports()),
    await runStep("cleanup-notifications", runCleanupNotifications),
    // Debtors: ledger PDFs whose 7-day WhatsApp link has expired (R2 only, no database)
    await runStep("ledger-share-cleanup", cleanupLedgerShares),
    // GSTR-1 Workbench: uploaded files of periods whose GSTR-3B is filed (the compact working stays)
    await runStep("gstr1-workbench-files", () => purgeFiledWorkbenchFiles()),
    // GSTR-2B / GSTR-3B: uploaded files of periods whose GSTR-3B is filed (the finalised result stays)
    await runStep("gst-tool-files", () => purgeFiledToolFiles()),
    // Debtors: on the 1st (or the next days, if missed) last month's recovery to Admin, once
    await runStep("recovery-report", sendMonthlyRecoveryReport),
    // Internal Audit: checks on anything new the agent brought that its own trigger missed; new points notified
    await runStep("audit-auto-checks", () => runAutoChecks()),
    // Internal Audit: the GSTR-2B lists re-matched (bills entered since clear), monthly parties review, GST / Claude reminders
    await runStep("audit-gst-daily", () => runDailyGst()),
    // Internal Audit: the 15-day report of each audit client to Admin and its reviewer, once per half-month (R2 + notifications)
    await runStep("audit-15-day-reports", () => runAuditReports()),
    // Internal Audit: yesterday's entries' follow-up prepared for staff to read and send (nothing goes out by itself)
    await runStep("audit-daily-followups", () => runFollowUps()),
    await runStep("billing-email-delivery", runBillingEmailDelivery),
  ];

  const failed = steps.filter((s) => !s.ok).map((s) => s.step);
  return NextResponse.json(
    { ok: failed.length === 0, failed, steps },
    { status: failed.length === 0 ? 200 : 500 }
  );
}
