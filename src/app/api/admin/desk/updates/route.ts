import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { CODE_RE } from "@/lib/desk";
import { bad, onlyAdmin, requireDeskAdmin } from "@/lib/desk-admin";
import { asDeskApp, DESK_APP_IDS, DESK_APPS } from "@/lib/desk-apps";
import { compareVersions, findInstaller, GitHubError, githubConfigured, githubReleases, releasesChanged, startBuild, VERSION_RE } from "@/lib/desk-updates";
import { pcs } from "@/lib/audit/agent";

export const dynamic = "force-dynamic";

// GET /api/admin/desk/updates?app=SG_DESK – for one app: versions published to its clients (newest first),
// the releases built on GitHub, and which version each of its clients runs now
export async function GET(request: NextRequest) {
  if (!(await requireDeskAdmin())) return onlyAdmin();
  const app = asDeskApp(request.nextUrl.searchParams.get("app"));
  const published = await prisma.deskRelease.findMany({ where: { app }, orderBy: [{ publishedAt: "desc" }], take: 200 });
  const desks = await prisma.deskClient.findMany({
    where: { active: true, app },
    orderBy: { name: "asc" },
    select: { code: true, name: true, appVersion: true, lastReportAt: true },
  });
  let github: Awaited<ReturnType<typeof githubReleases>> = [];
  let githubError: string | null = null;
  if (!githubConfigured()) githubError = "GitHub is not connected yet: add GITHUB_DESK_TOKEN in Vercel (see docs/CONTROL_CENTRE.md).";
  else {
    try {
      github = await githubReleases(app);
    } catch (e) {
      githubError = e instanceof GitHubError ? e.message : "GitHub not reachable just now";
    }
  }
  // The Audit Agent runs on every PC of a client: each PC's version and its last update try (from its heartbeats)
  const perPc: Record<string, { pc: string; version: string; seen: string; lastUpdate?: { to: string; at: string; error?: string } | null }[]> = {};
  if (app === "AUDIT_DESK") {
    for (const d of desks) perPc[d.code] = (await pcs(d.code)).map((p) => ({ pc: p.pc, version: p.version, seen: p.seen, lastUpdate: p.lastUpdate ?? null }));
  }
  const live = published.filter((p) => !p.withdrawn).map((p) => p.version).sort(compareVersions).pop() ?? null;
  return NextResponse.json({
    app,
    apps: DESK_APP_IDS.map((id) => ({ id, name: DESK_APPS[id].name, repo: DESK_APPS[id].repo(), canBuild: !!DESK_APPS[id].buildWorkflow })),
    published, github, githubError, desks, codes: desks.map((d) => d.code), perPc, latest: live,
  });
}

// PUT /api/admin/desk/updates – start building { app, version, notes? } on GitHub (apps with a build workflow)
export async function PUT(request: NextRequest) {
  if (!(await requireDeskAdmin())) return onlyAdmin();
  const b = await request.json().catch(() => ({}));
  const app = asDeskApp(b.app);
  const version = String(b.version ?? "").trim().replace(/^v/i, "");
  if (!VERSION_RE.test(version)) return bad("Choose a version like 1.2.0");
  try {
    await startBuild(app, version, String(b.notes ?? ""));
  } catch (e) {
    return bad(e instanceof GitHubError ? e.message : "GitHub not reachable just now; try again");
  }
  return NextResponse.json({ ok: true, message: `Building ${DESK_APPS[app].name} ${version} on GitHub (about 3 minutes). Then publish it below.` });
}

// POST /api/admin/desk/updates – publish { app, version, notes?, mandatory?, clientCodes? }.
// The installer and its SHA-256 are taken from the app's GitHub release v<version>.
export async function POST(request: NextRequest) {
  const admin = await requireDeskAdmin();
  if (!admin) return onlyAdmin();
  const b = await request.json().catch(() => ({}));
  const app = asDeskApp(b.app);
  const version = String(b.version ?? "").trim().replace(/^v/i, "");
  if (!VERSION_RE.test(version)) return bad("Choose a version like 1.2.0");
  const codes: string[] = Array.isArray(b.clientCodes)
    ? [...new Set<string>(b.clientCodes.map((c: unknown) => String(c).toUpperCase()))].sort()
    : [];
  if (codes.some((c) => !CODE_RE.test(c))) return bad("Unknown client code");
  if (codes.length) {
    const other = await prisma.deskClient.findMany({ where: { code: { in: codes }, NOT: { app } }, select: { code: true } });
    if (other.length) return bad(`${other.map((o) => o.code).join(", ")} does not use ${DESK_APPS[app].name}`);
  }
  const same = await prisma.deskRelease.findFirst({ where: { app, version, withdrawn: false, clientCodes: { equals: codes } } });
  if (same)
    return bad(`${DESK_APPS[app].name} ${version} is already published to ${codes.length ? codes.join(", ") : "all its clients"}`);
  let inst;
  try {
    inst = await findInstaller(app, version);
  } catch (e) {
    return bad(e instanceof GitHubError ? e.message : "GitHub not reachable just now; try again");
  }
  const release = await prisma.deskRelease.create({
    data: {
      app, version, notes: b.notes ? String(b.notes).slice(0, 2000) : null, mandatory: b.mandatory === true,
      ...inst, clientCodes: codes, publishedBy: admin.name.slice(0, 50),
    },
  });
  await releasesChanged();
  return NextResponse.json({ release }, { status: 201 });
}

// PATCH /api/admin/desk/updates – { id, withdrawn: true|false }
export async function PATCH(request: NextRequest) {
  if (!(await requireDeskAdmin())) return onlyAdmin();
  const b = await request.json().catch(() => ({}));
  const id = Number(b.id);
  if (!Number.isInteger(id) || typeof b.withdrawn !== "boolean") return bad("Choose a version");
  await prisma.deskRelease.update({ where: { id }, data: { withdrawn: b.withdrawn } });
  await releasesChanged();
  return NextResponse.json({ ok: true });
}
