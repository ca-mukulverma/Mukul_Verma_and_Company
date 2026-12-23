import { NextResponse, after } from "next/server";
import crypto from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { syncTaskAssignments } from "@/lib/task-assignment";
import { sendTaskAssignedNotification } from "@/lib/notifications";

// Sajag (MV's personal assistant app on his phone) sends a task here only when he taps
// "Send to MV" on an item (docs/SAJAG.md). Nothing else from the phone ever reaches this app.
//
//   Authorization: Bearer <SAJAG_TOKEN>      (Vercel env, at least 20 characters)
//   Tasks are created as SAJAG_USER_EMAIL    (Vercel env: MV's own login email, an Admin or Partner)
//
// GET  -> the clients and staff for the pickers in Sajag
// POST -> { title, description?, dueDate?, clientId?, assignedToIds?, priority? } creates the task

const sha = (s: string) => crypto.createHash("sha256").update(s).digest();

async function sajagUser(request: Request) {
  const want = process.env.SAJAG_TOKEN;
  const email = process.env.SAJAG_USER_EMAIL;
  if (!want || want.length < 20 || !email) return null;
  const m = /^Bearer\s+(\S{20,200})$/.exec((request.headers.get("authorization") ?? "").trim());
  if (!m || !crypto.timingSafeEqual(sha(m[1]), sha(want))) return null;
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true, isActive: true } });
  if (!user || !user.isActive || (user.role !== "ADMIN" && user.role !== "PARTNER")) return null;
  return user;
}

export async function GET(request: Request) {
  const user = await sajagUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [clients, staff] = await Promise.all([
    prisma.client.findMany({
      where: { isGuest: false },
      select: { id: true, companyName: true, contactPerson: true },
      orderBy: { companyName: "asc" },
    }),
    prisma.user.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return NextResponse.json({
    clients: clients.map((c) => ({ id: c.id, name: c.companyName || c.contactPerson })),
    staff,
  });
}

const schema = z.object({
  title: z.string().trim().min(3).max(150),
  description: z.string().max(5000).optional(),
  dueDate: z.string().datetime().optional().nullable(),
  clientId: z.string().length(36).optional().nullable(),
  assignedToIds: z.array(z.string().length(36)).max(10).optional().default([]),
  priority: z.enum(["low", "medium", "high"]).optional().default("medium"),
});

export async function POST(request: Request) {
  const user = await sajagUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Validation error", details: parsed.error.errors }, { status: 400 });
  const d = parsed.data;

  const task = await prisma.$transaction(async (tx) => {
    const created = await tx.task.create({
      data: {
        title: d.title,
        description: d.description ? `${d.description}\n\n(From Sajag)` : "(From Sajag)",
        priority: d.priority,
        status: "pending",
        dueDate: d.dueDate ? new Date(d.dueDate) : null,
        assignedById: user.id,
        clientId: d.clientId ?? null,
      },
    });
    return syncTaskAssignments(tx, created.id, d.assignedToIds);
  });
  if (!task) return NextResponse.json({ error: "Failed to create task" }, { status: 500 });

  await prisma.activity.create({
    data: { type: "task", action: "created", target: d.title, details: { taskId: task.id, via: "sajag" }, userId: user.id },
  });

  const due = d.dueDate ? new Date(d.dueDate) : undefined;
  const notify = d.assignedToIds.filter((id) => id !== user.id);
  after(() => Promise.all(notify.map((id) => sendTaskAssignedNotification(task.id, d.title, user.id, id, undefined, due))));

  return NextResponse.json({ id: task.id }, { status: 201 });
}
