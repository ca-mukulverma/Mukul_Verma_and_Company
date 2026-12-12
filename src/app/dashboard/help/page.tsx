"use client";

import Link from "next/link";
import { BookOpen, PlayCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useLanguage } from "@/components/language-provider";
import { START_TOUR_EVENT } from "@/components/onboarding/tour";
import { GstGuideButton } from "@/components/compliance/gst-guide";

interface Section {
  id: string;
  title: string;
  steps: string[];
  link?: { href: string; label: string };
  // Shows the GST portal step-by-step guide button (English / Hindi / Hinglish)
  gstGuide?: boolean;
}

// The staff guide inside the app. Each page's "?" button opens its section
// here (/dashboard/help#<section>). The full manuals are in docs/ in the code.
const SECTIONS: Section[] = [
  {
    id: "my-work",
    title: "Today (My work)",
    steps: [
      "Today is the first page after you log in. It lists everything waiting for you: your tasks, the compliance work of the teams you are on that is due in the next 7 days, and billing work waiting for you.",
      "Red means overdue, amber due today, blue due in the next 3 days.",
      "Start moves a task to In progress. Mark done completes it; its bill goes to billing on its own. Both show Undo for a few seconds.",
      "Open on a compliance line opens the sheet on that period with the item's window already open.",
      "Reply needed (at the top) lists comments that ask for your reply. They stay until you reply: press Reply, type or pick a quick comment, and send.",
      "Your task discussions in short is Claude's summary of your tasks' comments, written once a day.",
      "Every day around noon you also get one notification with the same summary (your daily digest). Single notifications, such as a new task or a bill sent for your amount, still arrive as they happen.",
    ],
    link: { href: "/dashboard/my-work", label: "Open Today" },
  },
  {
    id: "whats-new",
    title: "What's new",
    steps: [
      "When something new is added to the app, a short card tells you about it the next time you open the app, and a notification arrives on your phone.",
      "Show me opens the page and points at the button to tap. Got it closes the card.",
      "Menu → What's new lists every card again, so you can read it or press Show me any time.",
    ],
    link: { href: "/dashboard/whats-new", label: "Open What's new" },
  },
  {
    id: "attendance",
    title: "Attendance",
    steps: [
      "When you come to the office, open Today and tap Mark attendance. It can be marked once a day; the time is saved automatically and shown on the card.",
      "There is no attendance on Sundays, and the button doesn't show for people who don't mark attendance.",
      "Office time is 11:30 AM. Marking up to 11:35 AM is on time (5 minutes' grace); after that the app tells you how late you are, counted from 11:30, and the admin's report shows the day in amber.",
      "If you haven't marked attendance by about 12 noon, you get a reminder notification (not on Sundays).",
      "Only the admin sees the report: Admin → Attendance shows who has marked today and the time each person marked on every day of the month, and downloads it for Excel.",
      "On the same page the admin turns attendance off for the partners (or anyone) who don't need to mark it.",
      "Each time someone marks attendance, the admin gets a notification (“… came to office”), which also says how late the person is. The admin chooses which partners get it too, on the same page.",
    ],
  },
  {
    id: "search",
    title: "Finding anything",
    steps: [
      "Click the search box at the top, or press Ctrl+K (⌘K on Mac) or /.",
      "Type at least 2 letters: a client's name, PAN, GSTIN, email or phone; a task title; a bill number; or a colleague's name.",
      "The same box jumps to any page (type “billing”, “compliance” …) and has quick actions such as New task.",
    ],
  },
  {
    id: "tasks",
    title: "Tasks",
    steps: [
      "Tasks are for occasional work. Recurring returns are in Compliance.",
      "The list has views: Active (work to do), Done – awaiting bill (completed, bill not numbered yet, with how many days it has waited), Closed (billed or no bill), and for Admin Deletion requests.",
      "Each card shows the last activity and who the task is waiting on. Quick filters: Waiting on me, Unanswered comment, Overdue, No update 3+ days.",
      "Click a card to open the task in a side panel; the arrow keys move to the previous or next task. Open full page shows it on its own page.",
      "Admins, and partners Admin switches on (Settings → Permissions → Follow up tasks), see the last three comments on each card and comment with one click. Their comments ask everyone else on the task for a reply, unless No reply needed is ticked. Admin edits the one-click comments under Quick comments.",
      "Type @ in any comment box and pick a name to tag someone: only the people you tag are asked to reply, and it waits on their Today until they answer. Anyone can tag the people on the task and the Admins. Admins and partners can also tag someone not on the task; posting adds them to it.",
      "There is no Cancelled status. Admin deletes a task directly; anyone else on the task uses Request deletion with a reason, and Admin approves or rejects it. A task with a bill can't be deleted until the bill is dealt with.",
      "When a task is marked Completed its bill is created for the billing manager automatically. If you clicked by mistake, use Undo in the message that appears.",
      "Admins and Partners create tasks. Start from a template (ITR, GST notice reply, Income tax notice, ROC, GST registration, Tax audit, Accounting) to get the title, priority, due date and checklist filled in. “Assign to me” adds yourself.",
      "Task type GST registration (the GST registration template sets it): when the task is completed, a compulsory task “Add bank account in GST” is created for the same client and people, due in 30 days, with no bill. Only Admin can close it as not needed, with a reason. The completed registration task also asks for the new GSTIN to save on the client.",
      "Leaving a form with unsaved changes asks you first.",
      "Export tasks (Admins and Partners) downloads the tasks to Excel. Import tasks adds them again from that file as new tasks, for example after a fresh start: clients and staff are found again by GSTIN, name or email, and every row is checked before anything is saved.",
    ],
    link: { href: "/dashboard/tasks", label: "Open Tasks" },
  },
  {
    id: "compliance",
    title: "Compliance sheets",
    steps: [
      "GST sheet, TDS sheet and Other work list every client's returns for a period. The red number on a tab is how many are overdue.",
      "Click any cell to open the item: tick Data received, enter the tax payable, mark it filed with the ARN, attach the PDF/JSON. A NIL return needs only the PDF; the JSON isn't required for it. Occasional steps (GSTR-1A, the fee) are under More options.",
      "Adjustments: if anything was adjusted in the return (an earlier month's invoice added, ITC reversed, a credit note set off …), write it in your own words in the box under Mark as filed. After filing, use Add adjustment in the same window. Tick Follow up in the next period and it is shown at the top of the next period's window. They are kept on the client's page (Compliance → Clients → Return adjustments, and a dot in Year at a glance) and are never sent to the client. You can change or delete your own on the same day; after that, ask an Admin or Partner.",
      "Use the filter buttons above the sheet: My clients (clients you manage), Data not received, To file, Filed – files pending, Overdue, Locked, Completed. Your choice is remembered.",
      "Tick several clients to mark Data received or send reminders to all of them together. Remind all with data pending reminds everyone shown.",
      "The colour key above the sheet explains the colours. A lock means an earlier period or step must be finished first.",
      "The header row and client names stay in view while you scroll a long sheet.",
      "Setup (Admins and Partners) stays on the Compliance page: work types, teams, due dates, files needed and fees.",
      "GST downloads lists, for a month, the clients whose GST return files aren't all saved. On a client's page, the GST portal box (below the GST working) shows each month's files as saved, missing, not due yet or only if filed.",
      "With the GST extension installed (Chrome or Edge; the GST portal box shows how), Download … from the GST portal opens the portal with the client's saved GST login filled in. You type the captcha and OTP; the ticked files are then fetched, saved through Upload documents, and the portal logs out by itself.",
      "Step-by-step guide (button below and in the GST portal box): installing and updating the GST extension, saving the client's GST login, downloading, and what each result means, in English, Hindi or Hinglish.",
      "A return not filed on the portal yet (its box offers Prepare Online / Prepare Offline or FILE instead of Download) is shown as Not filed on the portal and skipped: the extension never files anything. GSTR-1 JSON is asked for on the first visit and collected on the next one (about 20 minutes later).",
    ],
    link: { href: "/dashboard/compliance", label: "Open Compliance" },
    gstGuide: true,
  },
  {
    id: "billing",
    title: "Billing",
    steps: [
      "Log work: enter work done that is not a task (tasks go to billing by themselves when completed). Add another logs several pieces of work at once. My entries shows where each one is; Log again repeats monthly work.",
      "If a bill is sent to you for the amount (Awaiting my amount): type the fee in its box and press Save all (Enter amount also shows the client's earlier fees), Send back with a remark, or Not billable with the reason if you feel it should not be billed. Admin and the billing managers are told and can reopen it.",
      "Billing managers: tick several new bills to set GST / Non-GST or send them all for the amount at once. The oldest bills are at the top; the days chip turns red when a bill is overdue.",
      "A bill that was sent back, or returned by Admin, shows a red Sent back / Returned by Admin badge and the comment in full. Billing managers find them under the Sent back filter. Deal with the comment before sending the bill on again.",
      "Billing managers work in MVC bills / B Edge bills; Admin gives Final approval. Tally export, Connectors and Admin's setup (number series, company profiles, bill emails) are in the Billing settings menu.",
      "Bills are dated on the day of final approval, so approve them before the month ends.",
      "GST return (MVC billing managers and Admin): choose the return month, tick numbered GST bills and Push. Each gets the next number of the separate GST return series (e.g. GR/26-27/001), used only in the GST return and never on the bill, in emails or in Tally. The month's register shows them with the tax for GSTR-1 and downloads to Excel. Only Admin can undo a push, from the latest numbers back. Admin sets the next number in Billing settings → Number series.",
    ],
    link: { href: "/dashboard/billing", label: "Open Billing" },
  },
  {
    id: "work-done",
    title: "Work done",
    steps: [
      "One list of finished work: completed tasks, work logged for billing, and compliance returns filed or completed. Fees are not shown.",
      "Done by: for a task, the people it is assigned to (and who marked it completed, if someone else); for logged work, the person who logged it; for compliance, who filed it (and who checked it).",
      "Pick the dates (This month / Last month), a staff member, the firm, the kind of work, or search by work or client name. Click a row to open the task or compliance sheet.",
      "By staff shows how much work each person did in those dates; click a name to see their work. Excel downloads the list with the same filters, plus a By staff sheet.",
      "Everyone sees their own work here. Admin sees everyone's, and so do the partners Admin turns Work Done on for (Settings → Permissions).",
      "Logged wrongly? Admin and those partners see Correct on each piece of logged work. Fix who did it, the firm, client, work, date or remark; write what is being changed and why, and choose on whose request (a member of staff, the client, or no one). The person who logged it is told, the row shows Corrected, and every correction is kept with the bill's history. Once the bill is approved, only who did it and the remark can be corrected here.",
    ],
    link: { href: "/dashboard/work-done", label: "Open Work done" },
  },
  {
    id: "clients",
    title: "Clients",
    steps: [
      "Open a client to see their details, tasks, documents, history and logins. Recent activity at the top shows the latest work done for them and by whom.",
      "Send to Client emails the client what they asked for (returns, challans, ITR, certificates) in one go.",
      "New task (Admins and Partners) creates a task already linked to the client.",
      "Client pickers show the last 5 clients you picked at the top.",
      "Export to Excel (Admins and Partners) downloads the details of all clients, or only the ones you tick, with their compliance setup and TDS/RCM payments. Admin can also include logins and passwords. The file can be uploaded again in Import from Excel. Compliance history is a separate download in the same window.",
    ],
    link: { href: "/dashboard/clients", label: "Open Clients" },
  },
  {
    id: "notifications",
    title: "Notifications",
    steps: [
      "The bell at the top shows your unread notifications. Click one to open the task, bill or sheet it is about; it leaves the bell, together with the task's other notifications. Opening a task clears its notifications too. Clear all empties the bell. Every notification stays under See all notifications.",
      "Task notifications have Reply: answer without leaving the page, with a quick comment or your own words.",
      "You get one notification for each change: a task completed or moved, a comment, or a reply asked of you.",
      "Every notification also goes to your phone if notifications are on there. Notifications can't be switched off one by one: everyone gets the alerts for their own work.",
      "If you see “Notifications are off on this device”, tap Turn on.",
    ],
    link: { href: "/dashboard/settings/notifications", label: "Notification settings" },
  },
  {
    id: "phone",
    title: "Using the app on your phone",
    steps: [
      "iPhone (iOS 16.4 or later): open the site in Safari → Share → Add to Home Screen → Add. Open MV Company from the Home Screen, sign in, then Settings → Notifications → Enable notifications on this device → Allow.",
      "Android: open the site in Chrome → menu (⋮) → Install app (or Add to Home screen). Then Settings → Notifications → Enable notifications on this device.",
      "If phone alerts stop: open the app once (it re-registers the phone by itself). If they still don't come, check that notifications for MV Company are allowed in the phone's settings and that Focus / Do Not Disturb is off.",
      "On the phone, the bar at the bottom has Today, Tasks, Compliance, Clients and Menu.",
    ],
  },
  {
    id: "shortcuts",
    title: "Keyboard shortcuts",
    steps: [
      "Ctrl+K or / – search.",
      "G then a letter – open a page: G M Today, G T Tasks, G P Compliance, G C Clients, G B Billing, G D Dashboard, G S Settings, G E Help (G U Users for Admins and Partners).",
      "N – new task (Admins and Partners).",
      "? – the list of shortcuts. Shortcuts don't work while you are typing in a box.",
    ],
  },
  {
    id: "language",
    title: "Hindi / English",
    steps: [
      "The language button at the top (or Menu → हिंदी on the phone) shows the menu, header, Today and Help headings in Hindi. Your choice is kept on that device. Forms and sheets stay in English.",
    ],
  },
];

export default function HelpPage() {
  const { t } = useLanguage();
  const sections = SECTIONS;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <BookOpen className="h-6 w-6" />
            {t("How to use the app")}
          </h1>
          <p className="text-muted-foreground">Short steps for each part of the app. The ? next to a page title opens its part here.</p>
        </div>
        <Button variant="outline" onClick={() => window.dispatchEvent(new Event(START_TOUR_EVENT))}>
          <PlayCircle className="mr-2 h-4 w-4" />
          {t("Take the tour")}
        </Button>
      </div>

      <nav className="flex flex-wrap gap-2" aria-label="Help sections">
        {sections.map((s) => (
          <a key={s.id} href={`#${s.id}`} className="rounded-full border px-3 py-1 text-sm hover:bg-muted">
            {s.title}
          </a>
        ))}
      </nav>

      {sections.map((section) => (
        <Card key={section.id} id={section.id} className="scroll-mt-20 target:ring-2 target:ring-primary">
          <CardHeader className="pb-2">
            <CardTitle className="text-lg">{section.title}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed">
              {section.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            {(section.link || section.gstGuide) && (
              <div className="flex flex-wrap gap-2">
                {section.link && (
                  <Button asChild size="sm" variant="secondary">
                    <Link href={section.link.href}>{section.link.label}</Link>
                  </Button>
                )}
                {section.gstGuide && <GstGuideButton label="GST portal downloads: step-by-step guide (English / हिंदी / Hinglish)" />}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
