import type { Metadata } from "next";
import { Download } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { getDownloadLink } from "@/lib/desk-links";
import { installerName, releasesFor } from "@/lib/desk-updates";
import { asDeskApp, DESK_APPS } from "@/lib/desk-apps";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Download from MVC & Company", robots: { index: false, follow: false } };

// /get/<token> – a personal download link made by Admin (Control Centre → Download links). No sign-in.
// It offers the newest version of the app the link's client uses (Gudakesa Desk, SG Desk …).
export default async function GetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await getDownloadLink(token).catch(() => null);
  const desk = link
    ? await prisma.deskClient.findUnique({ where: { code: link.code }, select: { app: true } }).catch(() => null)
    : null;
  const app = DESK_APPS[asDeskApp(desk?.app)];
  const rel = link ? (await releasesFor(link.code, app.id).catch(() => []))[0] : undefined;
  if (!link || !rel) {
    return (
      <main className="mx-auto max-w-xl p-6 text-center">
        <h1 className="text-xl font-semibold">This download link has expired</h1>
        <p className="mt-2 text-muted-foreground">Please ask MVC &amp; Company for a new link.</p>
      </main>
    );
  }
  const until = new Date(link.expiresAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  return (
    <main className="mx-auto max-w-xl p-6">
      <h1 className="text-2xl font-semibold">Hello {link.person}</h1>
      <p className="mt-2">MVC &amp; Company has sent you the accounting software ({app.usedFor}).</p>
      <div className="mt-6 rounded-xl border p-5 shadow-sm">
        <h2 className="text-lg font-semibold">
          {app.name} {rel.version}
        </h2>
        {rel.notes && <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">{rel.notes}</p>}
        <a
          href={`/api/public/desk-get/${token}`}
          className="mt-4 inline-flex w-full items-center justify-center rounded-lg bg-blue-700 px-4 py-3 text-base font-semibold text-white"
        >
          <Download className="mr-2 h-5 w-5" /> Download for Windows
        </a>
        <p className="mt-2 text-xs text-muted-foreground">This link is only for you and works until {until}.</p>
      </div>
      <h3 className="mt-6 font-semibold">How to install (2 minutes)</h3>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
        <li>Use the Windows PC on which TallyPrime is used.</li>
        <li>
          Open the downloaded file <b>{installerName(app.id, rel.version)}</b>. If Windows asks, click{" "}
          <b>More info → Run anyway</b>.
        </li>
        <li>Click <b>Install</b>. No administrator password is needed.</li>
        <li>
          Open <b>{app.name}</b> from the Start menu. MVC will give you the key for Settings → MVC Control Centre.
        </li>
      </ol>
    </main>
  );
}
